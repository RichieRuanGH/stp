import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Database, Tx } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { writeChangeLog } from './change-log.repository';
import type {
  AddAssetsDto,
  CheckWhitelistAccountDto,
  CreateWhitelistEntryDto,
  UpdateWhitelistEntryDto,
} from './whitelist.dto';
import {
  toWhitelistResponse,
  type AccountUsersResponse,
  type WhitelistResponse,
} from './whitelist-response';
import {
  findOtherAccountUsers,
  findWhitelistEntry,
  insertWhitelistEntry,
  listAccountEntries,
  listWhitelist,
  type AccountRef,
  updateWhitelistEntry,
  whitelistFacets,
  whitelistTypeCounts,
  type WhitelistFilter,
  type WhitelistTypeCounts,
} from './whitelist.repository';

const OBJECT_TABLE = 'customer.whitelist_entry';

/** A whitelist change that was made, or only asked for (nothing has changed yet). */
export type WhitelistOutcome =
  | { readonly applied: true; readonly value: WhitelistResponse }
  | { readonly applied: false; readonly requestId: string };

/** Entries added, or only asked for: one request per asset. */
export type WhitelistCreateOutcome =
  | { readonly applied: true; readonly values: readonly WhitelistResponse[] }
  | { readonly applied: false; readonly requestIds: readonly string[] };

/** The value of a change that was made; says so if it only turned out to need a second person. */
export function appliedEntry(outcome: WhitelistOutcome): WhitelistResponse {
  if (!outcome.applied) {
    throw new ApiError(
      409,
      'APPROVAL_REQUIRED',
      `This change needs a second person to approve it first (request ${outcome.requestId}).`,
    );
  }
  return outcome.value;
}

/** A request needs a reason for the person who reads it; a change made at once does not. */
function reasonOf(reason: string | undefined): string {
  const text = reason?.trim();
  if (!text) {
    throw new ApiError(
      400,
      'REASON_REQUIRED',
      'This change needs a second person to approve it, and a reason for them to read.',
    );
  }
  return text;
}

/**
 * The whitelist: the accounts and addresses that say which customer a deposit came from.
 *
 * It is the only thing customer matching reads (decisions.md §4), so an entry here decides
 * where money goes. Two consequences shape this service: the match key is built by the
 * database and never by this code, and reading the account details in full is a permission
 * that leaves a record.
 */
@Injectable()
export class WhitelistService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  /**
   * Lists entries, masked unless `full`.
   *
   * The unmasked read writes a `SENSITIVE_VIEWED` event — one per request, not one per row.
   * The question it answers later is "who looked at this customer's accounts", and a row-by-row
   * log would answer it less clearly and cost more.
   */
  /**
   * Lists entries, in full. No masking and no audit event for reading (decided 2026-10-15): an
   * operator choosing a sender account must be able to tell two accounts apart.
   */
  async list(
    filter: WhitelistFilter,
  ): Promise<{ rows: readonly WhitelistResponse[]; total: number }> {
    const { rows, total } = await listWhitelist(this.db, filter);
    return { rows: rows.map((r) => toWhitelistResponse(r)), total };
  }

  /** The values the picker's filter dropdowns offer. No account detail in them. */
  async facets(entryType: string | undefined) {
    return whitelistFacets(this.db, entryType);
  }

  /**
   * The numbers on the Bank / Crypto tabs.
   *
   * No audit event and no permission beyond `CUSTOMER_VIEW`: a count carries no account detail,
   * and writing a `SENSITIVE_VIEWED` row for every tab render would bury the reads that matter.
   */
  async counts(filter: {
    readonly customerId?: string | undefined;
    readonly status?: string | undefined;
    readonly search?: string | undefined;
  }): Promise<WhitelistTypeCounts> {
    return whitelistTypeCounts(this.db, filter);
  }

  /**
   * Who else already uses this account. Normalises it first, with the same database functions the
   * row will go through, so "0620 00" and "062000" are the same account here too.
   */
  async checkAccount(input: CheckWhitelistAccountDto): Promise<AccountUsersResponse> {
    const parts = await this.guard(() => this.normalised(input));
    const others = await findOtherAccountUsers(
      this.db,
      refOf(input.entryType, parts),
      input.customerId,
    );
    return { customers: others.map((o) => ({ ...o })) };
  }

  /**
   * Adds an account to a customer, for one or more assets: one entry each.
   *
   * If another customer already uses the account, the person adding it must say so knowingly:
   * without `sharedAccountReason` this is a 409 `ACCOUNT_SHARED` naming those customers, and with
   * it the reason goes on every entry made and into the audit log. With dual approval each asset
   * is its own request (the database compares a request with the one row it creates).
   */
  async create(input: CreateWhitelistEntryDto, actor: AuditActor): Promise<WhitelistCreateOutcome> {
    const actorId = this.actorId(actor);
    assertOneKindOnly(input);
    const fiat = input.entryType === 'FIAT_ACCOUNT';
    const { reason, currencies, sharedAccountReason, ...entry } = input;
    const assets = distinctAssets(currencies);

    // The schema compares what is proposed with the row AFTER it has normalised the account
    // details, so everything below works from the normalised values.
    const parts = await this.guard(() => this.normalised(entry));
    const others = await findOtherAccountUsers(
      this.db,
      refOf(entry.entryType, parts),
      entry.customerId,
    );
    const sharedReason = others.length > 0 ? sharedAccountReason?.trim() : undefined;
    if (others.length > 0 && !sharedReason) throw accountShared(others);

    if (await this.approvals.isRequired('WHITELIST_CREATE')) {
      const text = reasonOf(reason);
      const requestIds = await this.guard(() =>
        withTx(this.db, async (tx) => {
          const ids: string[] = [];
          for (const currency of assets) {
            ids.push(
              await this.approvals.submit(
                tx,
                { ...actor, userId: actorId },
                {
                  type: 'WHITELIST_CREATE',
                  reason: text,
                  customerId: entry.customerId,
                  proposed: {
                    entry_id: randomUUID(),
                    customer_id: entry.customerId,
                    entry_type: entry.entryType,
                    label: entry.label,
                    currency,
                    status: 'ACTIVE',
                    ...(sharedReason ? { shared_account_reason: sharedReason } : {}),
                    ...(entry.note ? { note: entry.note } : {}),
                    ...(fiat
                      ? {
                          ...(entry.accountName ? { account_name: entry.accountName } : {}),
                          institution_code: parts.institutionCode,
                          account_number: parts.accountNumber,
                        }
                      : {
                          address: parts.address,
                          network: parts.network,
                          ...(parts.memoTag ? { memo_tag: parts.memoTag } : {}),
                        }),
                  },
                },
              ),
            );
          }
          return ids;
        }),
      );
      return { applied: false, requestIds };
    }

    const rows = await this.guard(() =>
      withTx(this.db, async (tx) => {
        const made = [];
        for (const currency of assets) {
          made.push(
            await this.applyCreate(
              tx,
              randomUUID(),
              {
                ...entry,
                currency,
                ...(sharedReason ? { sharedAccountReason: sharedReason } : {}),
              },
              actorId,
              actor,
            ),
          );
        }
        return made;
      }),
    );
    // The creator sees what they entered. They are holding the details already, and an entry
    // whose key they cannot read is one they cannot check.
    return { applied: true, values: rows.map((r) => toWhitelistResponse(r)) };
  }

  /** Every entry of the customer for this entry's account: one per asset, active or not. */
  async accountEntries(entryId: string): Promise<readonly WhitelistResponse[]> {
    const entry = await findWhitelistEntry(this.db, entryId);
    if (!entry) {
      throw new ApiError(
        404,
        'WHITELIST_ENTRY_NOT_FOUND',
        `No whitelist entry with id ${entryId}.`,
      );
    }
    const rows = await listAccountEntries(this.db, rowRef(entry), entry.customer_id);
    return rows.map((r) => toWhitelistResponse(r));
  }

  /** Adds assets to an existing account: a new entry for each, copied from this one. */
  async addAssets(
    entryId: string,
    dto: AddAssetsDto,
    actor: AuditActor,
  ): Promise<WhitelistCreateOutcome> {
    const entry = await findWhitelistEntry(this.db, entryId);
    if (!entry) {
      throw new ApiError(
        404,
        'WHITELIST_ENTRY_NOT_FOUND',
        `No whitelist entry with id ${entryId}.`,
      );
    }
    const fiat = entry.entry_type === 'FIAT_ACCOUNT';
    return this.create(
      {
        customerId: entry.customer_id,
        entryType: entry.entry_type as CreateWhitelistEntryDto['entryType'],
        label: entry.label,
        currencies: dto.currencies,
        ...(entry.note ? { note: entry.note } : {}),
        ...(dto.reason ? { reason: dto.reason } : {}),
        // An account that was shared on purpose stays so: the reason given then carries over.
        ...((dto.sharedAccountReason ?? entry.shared_account_reason)
          ? {
              sharedAccountReason: (dto.sharedAccountReason ??
                entry.shared_account_reason) as string,
            }
          : {}),
        ...(fiat
          ? {
              ...(entry.account_name ? { accountName: entry.account_name } : {}),
              institutionCode: entry.institution_code as string,
              accountNumber: entry.account_number as string,
            }
          : {
              address: entry.address as string,
              network: entry.network as string,
              ...(entry.memo_tag ? { memoTag: entry.memo_tag } : {}),
            }),
      } as CreateWhitelistEntryDto,
      actor,
    );
  }

  /**
   * Makes the entry: the row, its change-log entry and the audit event, in the caller's
   * transaction. `actorId` is the maker; `actor` is who is acting now (see
   * `CustomersService.applyCreate`).
   */
  async applyCreate(
    tx: Tx,
    entryId: string,
    input: Omit<CreateWhitelistEntryDto, 'reason' | 'currencies' | 'sharedAccountReason'> & {
      readonly currency: string;
      readonly sharedAccountReason?: string;
    },
    actorId: string,
    actor: AuditActor,
    approvalRequestId?: string,
  ) {
    const fiat = input.entryType === 'FIAT_ACCOUNT';
    await insertWhitelistEntry(tx, {
      entryId,
      customerId: input.customerId,
      entryType: input.entryType,
      label: input.label,
      currency: input.currency,
      sharedAccountReason: input.sharedAccountReason ?? null,
      accountName: fiat ? (input.accountName ?? null) : null,
      institutionCode: fiat ? (input.institutionCode ?? null) : null,
      accountNumber: fiat ? (input.accountNumber ?? null) : null,
      address: fiat ? null : (input.address ?? null),
      network: fiat ? null : (input.network ?? null),
      memoTag: fiat ? null : (input.memoTag ?? null),
      note: input.note ?? null,
      actorId,
    });

    // Read back, because the trigger normalised the account details.
    // Returning what was sent would show the operator their own input, not the row.
    const created = await findWhitelistEntry(tx, entryId);
    if (!created) {
      throw new ApiError(500, 'ENTRY_MISSING_AFTER_WRITE', 'The entry could not be read back.');
    }

    await writeChangeLog(tx, {
      customerId: input.customerId,
      entryId,
      operation: 'CREATE',
      operatorId: actorId,
      after: created,
      ...(approvalRequestId && actor.userId
        ? { approval: { requestId: approvalRequestId, approvedBy: actor.userId } }
        : {}),
    });

    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_CREATED',
      objectTable: OBJECT_TABLE,
      objectId: entryId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      // Masked by AuditService: the audit log is widely readable and exported.
      after: created,
    });
    if (created.shared_account_reason) {
      await this.recordShared(tx, actor, created, approvalRequestId);
    }
    return created;
  }

  /** The audit event for an account added although another customer uses it. */
  private async recordShared(
    tx: Tx,
    actor: AuditActor,
    entry: Awaited<ReturnType<typeof findWhitelistEntry>> & object,
    approvalRequestId?: string,
  ): Promise<void> {
    const others = await findOtherAccountUsers(tx, rowRef(entry), entry.customer_id);
    await this.audit.record(tx, {
      actor,
      eventType: 'WHITELIST_ACCOUNT_SHARED',
      objectTable: OBJECT_TABLE,
      objectId: entry.entry_id,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      detail: {
        reason: entry.shared_account_reason,
        customer_id: entry.customer_id,
        customer_name: entry.customer_name,
        other_customers: others.map((o) => ({ customer_id: o.customerId, name: o.customerName })),
      },
    });
  }

  async update(
    entryId: string,
    dto: UpdateWhitelistEntryDto,
    actor: AuditActor,
  ): Promise<WhitelistOutcome> {
    const actorId = this.actorId(actor);
    const { reason, sharedAccountReason, ...base } = dto;
    const given = Object.values(base).filter((v) => v !== undefined);
    if (given.length === 0) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }

    // Switching an entry back on for an account another customer now uses needs the same
    // knowing confirmation as adding it.
    let changes: Omit<UpdateWhitelistEntryDto, 'reason'> = base;
    if (base.status === 'ACTIVE') {
      const current = await findWhitelistEntry(this.db, entryId);
      if (current && current.status !== 'ACTIVE') {
        const others = await findOtherAccountUsers(this.db, rowRef(current), current.customer_id);
        const why = sharedAccountReason?.trim();
        if (others.length > 0 && !why) throw accountShared(others);
        if (others.length > 0 && why) changes = { ...base, sharedAccountReason: why };
      }
    }

    // Disabling an entry is the one change that never waits for a second person.
    const onlyDisable =
      changes.status !== undefined && given.length === 1 && changes.status !== 'ACTIVE';
    if (!onlyDisable && (await this.approvals.isRequired('WHITELIST_UPDATE'))) {
      const before = await findWhitelistEntry(this.db, entryId);
      if (!before) {
        throw new ApiError(
          404,
          'WHITELIST_ENTRY_NOT_FOUND',
          `No whitelist entry with id ${entryId}.`,
        );
      }
      const proposed: Record<string, string | null> = {};
      const previous: Record<string, string | null> = {};
      const put = (
        column: 'label' | 'note' | 'status' | 'shared_account_reason',
        next: string | undefined,
      ) => {
        if (next === undefined) return;
        proposed[column] = next;
        previous[column] = before[column];
      };
      put('label', changes.label);
      put('note', changes.note);
      put('status', changes.status);
      put('shared_account_reason', changes.sharedAccountReason);
      const requestId = await this.approvals.submitNow(
        { ...actor, userId: actorId },
        {
          type: 'WHITELIST_UPDATE',
          reason: reasonOf(reason),
          customerId: before.customer_id,
          entryId,
          before: previous,
          proposed,
        },
      );
      return { applied: false, requestId };
    }

    const row = await this.guard(() =>
      withTx(this.db, (tx) => this.applyUpdate(tx, entryId, changes, actorId, actor)),
    );
    return { applied: true, value: toWhitelistResponse(row) };
  }

  /**
   * Switches off every active entry of a closed or deleted customer — of one customer, or of all
   * of them — in the caller's transaction. Each goes through `applyUpdate`, so each has its
   * change-log row and audit event like any other disable. Returns how many it switched off.
   *
   * A closed customer cannot be credited, so an entry that still points at it identifies a
   * sender nobody can pay and, worse, looks usable in a list. The database refuses to leave one
   * active when it is set (`trg_whitelist_open_customer`); this finds the ones that were already.
   */
  async disableOrphaned(
    tx: Tx,
    actorId: string,
    actor: AuditActor,
    customerId?: string,
  ): Promise<number> {
    let query = tx
      .selectFrom('customer.whitelist_entry as e')
      .innerJoin('customer.customer as c', 'c.customer_id', 'e.customer_id')
      .select('e.entry_id')
      .where('e.status', '=', 'ACTIVE')
      .where('c.status', 'in', ['CLOSED', 'DELETED']);
    if (customerId) query = query.where('e.customer_id', '=', customerId);
    const entries = await query.execute();
    for (const e of entries) {
      await this.applyUpdate(tx, e.entry_id, { status: 'DISABLED' }, actorId, actor);
    }
    return entries.length;
  }

  async applyUpdate(
    tx: Tx,
    entryId: string,
    changes: Omit<UpdateWhitelistEntryDto, 'reason'>,
    actorId: string,
    actor: AuditActor,
    approvalRequestId?: string,
  ) {
    const before = await findWhitelistEntry(tx, entryId);
    if (!before) {
      throw new ApiError(
        404,
        'WHITELIST_ENTRY_NOT_FOUND',
        `No whitelist entry with id ${entryId}.`,
      );
    }

    await updateWhitelistEntry(tx, entryId, changes, actorId);
    const after = await findWhitelistEntry(tx, entryId);
    if (!after) {
      throw new ApiError(
        404,
        'WHITELIST_ENTRY_NOT_FOUND',
        `No whitelist entry with id ${entryId}.`,
      );
    }

    await writeChangeLog(tx, {
      customerId: before.customer_id,
      entryId,
      operation: operationFor(before.status, after.status),
      operatorId: actorId,
      before,
      after,
      ...(approvalRequestId && actor.userId
        ? { approval: { requestId: approvalRequestId, approvedBy: actor.userId } }
        : {}),
    });

    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_UPDATED',
      objectTable: OBJECT_TABLE,
      objectId: entryId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      before,
      after,
    });
    if (changes.sharedAccountReason) {
      await this.recordShared(tx, actor, after, approvalRequestId);
    }
    return after;
  }

  /**
   * The account details as the database will store them. The same functions the insert trigger
   * calls, so what a request proposes is what the row will be.
   */
  private async normalised(entry: {
    readonly entryType: string;
    readonly institutionCode?: string | undefined;
    readonly accountNumber?: string | undefined;
    readonly address?: string | undefined;
    readonly network?: string | undefined;
    readonly memoTag?: string | undefined;
  }) {
    if (entry.entryType === 'FIAT_ACCOUNT') {
      const { rows } = await sql<{ institution_code: string; account_number: string }>`
        select institution_code, account_number
        from customer.check_account_parts(${entry.institutionCode ?? null}, ${entry.accountNumber ?? null}, true)`.execute(
        this.db,
      );
      return {
        institutionCode: rows[0]?.institution_code ?? null,
        accountNumber: rows[0]?.account_number ?? null,
        address: null,
        network: null,
        memoTag: null,
      };
    }
    const { rows } = await sql<{ network: string; address: string }>`
      select customer.normalise_network(${entry.network ?? null}) as network,
             customer.normalise_crypto_address(${entry.address ?? null}) as address`.execute(
      this.db,
    );
    return {
      institutionCode: null,
      accountNumber: null,
      address: rows[0]?.address ?? null,
      network: rows[0]?.network ?? null,
      memoTag: entry.memoTag?.trim() ? entry.memoTag.trim() : null,
    };
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
  }

  private actorId(actor: AuditActor): string {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    return actor.userId;
  }
}

/**
 * `customer.dict_operation_type` separates DISABLE and ENABLE from UPDATE.
 *
 * It is what makes "when did this account stop being used" answerable without reading every
 * row's data — and for a whitelist entry that is the question most often asked, because
 * disabling is how an account moves from one customer to another.
 */
function operationFor(before: string, after: string): 'UPDATE' | 'DISABLE' | 'ENABLE' {
  if (before === after) return 'UPDATE';
  return after === 'ACTIVE' ? 'ENABLE' : 'DISABLE';
}

/**
 * Refuses a body that mixes the two kinds of entry.
 *
 * `ck_whitelist_fiat` and `ck_whitelist_crypto` already forbid it, but as a check-constraint
 * violation: 422 naming a constraint, which tells an operator nothing and a developer only
 * where to start. A bank entry carrying an `address` is almost always a form or a mapping
 * sending the wrong half, and naming the field is the whole difference between a minute and an
 * afternoon.
 */
function assertOneKindOnly(input: CreateWhitelistEntryDto): void {
  const fiatOnly = ['accountName', 'institutionCode', 'accountNumber'] as const;
  const cryptoOnly = ['address', 'network', 'memoTag'] as const;

  const present = (keys: readonly string[]): readonly string[] =>
    keys.filter((k) => (input as unknown as Record<string, unknown>)[k] != null);

  if (input.entryType === 'FIAT_ACCOUNT') {
    const wrong = present(cryptoOnly);
    if (wrong.length > 0) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `A bank account entry cannot carry ${wrong.join(', ')}.`,
      );
    }
  } else {
    const wrong = present(fiatOnly);
    if (wrong.length > 0) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `A crypto address entry cannot carry ${wrong.join(', ')}.`,
      );
    }
  }
}

/** The assets as given, trimmed and without repeats (USD and usd are one asset). */
function distinctAssets(currencies: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of currencies) {
    const asset = c.trim();
    if (asset && !seen.has(asset.toUpperCase())) {
      seen.add(asset.toUpperCase());
      out.push(asset);
    }
  }
  if (out.length === 0) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Give at least one asset.');
  }
  return out;
}

/** An account as the repository looks it up, from normalised parts. */
function refOf(
  entryType: string,
  parts: {
    institutionCode: string | null;
    accountNumber: string | null;
    address: string | null;
    network: string | null;
    memoTag: string | null;
  },
): AccountRef {
  return { entryType, ...parts };
}

function rowRef(row: {
  entry_type: string;
  institution_code: string | null;
  account_number: string | null;
  address: string | null;
  network: string | null;
  memo_tag: string | null;
}): AccountRef {
  return {
    entryType: row.entry_type,
    institutionCode: row.institution_code,
    accountNumber: row.account_number,
    address: row.address,
    network: row.network,
    memoTag: row.memo_tag,
  };
}

/** The refusal that asks the operator to confirm: it names who already uses the account. */
function accountShared(
  others: readonly { customerName: string; customerId: string; customerStatus: string }[],
): ApiError {
  const who = others
    .map((o) => `${o.customerName} (${o.customerId.slice(-8)}, ${o.customerStatus.toLowerCase()})`)
    .join('; ');
  return new ApiError(
    409,
    'ACCOUNT_SHARED',
    `This account is already used by: ${who}. Confirm that it is shared and give a reason (sharedAccountReason) to add it anyway.`,
  );
}
