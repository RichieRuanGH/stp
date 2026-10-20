import { Inject, Injectable } from '@nestjs/common';
import type { CustomerRow } from './customer-response';
import type { Ledger } from '@stp/rooroo-ex-client';
import { randomUUID } from 'node:crypto';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Database, Tx } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { WhitelistService } from './whitelist.service';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { writeChangeLog } from './change-log.repository';
import { toCustomerResponse, type CustomerResponse } from './customer-response';
import type { CreateCustomerDto, UpdateCustomerDto } from './customer.dto';
import {
  customerStatusCounts,
  withBalances,
  findCustomer,
  insertCustomer,
  listCustomers,
  updateCustomer,
  type CustomerFilter,
  type CustomerStatusCounts,
} from './customers.repository';

const OBJECT_TABLE = 'customer.customer';

const DUPLICATE_LEDGER_MESSAGE =
  'Another customer already uses this RooRooEx account (provider, organisation and legal entity).';

/**
 * What a change that may need a second person came to: made now, or only asked for.
 * Asked for means nothing has changed yet.
 */
export type Outcome<T> =
  | { readonly applied: true; readonly value: T }
  | { readonly applied: false; readonly requestId: string };

/**
 * The value of a change that was made, for callers that can only proceed with the result (a script,
 * the sync). If the change turned out to need a second person it says so, rather than carrying on
 * with a customer that does not exist yet.
 */
export function applied<T>(outcome: Outcome<T>): T {
  if (!outcome.applied) {
    throw new ApiError(
      409,
      'APPROVAL_REQUIRED',
      `This change needs a second person to approve it first (request ${outcome.requestId}).`,
    );
  }
  return outcome.value;
}

/**
 * The request's two halves for a customer change, as columns of `customer.customer`: what it will
 * be and what it was. The schema compares both with the real row when the request is approved,
 * so a customer changed in the meantime makes the approval fail rather than overwrite.
 */
function requestedChange(
  changes: { name?: string; ledger?: Ledger; note?: string; status?: string },
  before: CustomerRow,
): { proposed: Record<string, string | null>; previous: Record<string, string | null> } {
  const proposed: Record<string, string | null> = {};
  const previous: Record<string, string | null> = {};
  const put = (column: string, next: string | null | undefined, was: string | null) => {
    if (next === undefined) return;
    proposed[column] = next;
    previous[column] = was;
  };
  put('customer_name', changes.name, before.customer_name);
  put('note', changes.note, before.note);
  put('status', changes.status, before.status);
  put('ledger_provider', changes.ledger?.provider, before.ledger_provider);
  put('ledger_cpty_org', changes.ledger?.cptyOrg, before.ledger_cpty_org);
  put('ledger_cpty_account', changes.ledger?.cptyAccount, before.ledger_cpty_account);
  return { proposed, previous };
}

/**
 * The customer book.
 *
 * Every write here goes in one transaction with two companions the database insists on: a
 * `customer.change_log` row and an audit event. Both triggers are deferred, so a change
 * written without them is accepted statement by statement and refused at COMMIT — they are
 * part of the write, not reporting bolted on afterwards.
 *
 * Whether a change needs a second person is `iam.approval_policy`, read at the moment of the
 * change. LOG_ONLY: it is made now, as always. DUAL_APPROVAL: it is submitted as a request and
 * nothing changes until another person approves — which makes the same change through
 * `applyCreate` / `applyUpdate`, in the approver's transaction, written in the maker's name (the
 * schema insists: `updated_by` must be the maker of the approved request). Disabling a customer
 * (suspend, close) never waits: the schema lets it through at once, so a suspect customer can be
 * stopped immediately.
 */
@Injectable()
export class CustomersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly whitelist: WhitelistService,
  ) {}

  async list(filter: CustomerFilter): Promise<{
    rows: readonly CustomerResponse[];
    total: number;
  }> {
    const { rows, total } = await listCustomers(this.db, filter);
    return { rows: rows.map(toCustomerResponse), total };
  }

  /** The numbers on the status tabs. Narrowed by the same search as `list`. */
  async counts(filter: { readonly search?: string | undefined }): Promise<CustomerStatusCounts> {
    return customerStatusCounts(this.db, filter);
  }

  /**
   * The provider is the organisation we sign in to RooRooEx as, and is the same for every
   * customer, so the form should not make an operator type it. Not a secret: it is the login
   * organisation saved on the RooRooEx page.
   */
  async ledgerDefaults(): Promise<{ provider: string | null }> {
    const row = await this.db
      .selectFrom('stp.rooroo_connection')
      .select('login_org')
      .where('connection_id', '=', 1)
      .executeTakeFirst();
    return { provider: row?.login_org ?? null };
  }

  /**
   * Every asset any customer's ledger holds, once each. A list of codes to pick from when typing
   * an asset — deliberately not tied to a customer: which customer a deposit belongs to is decided
   * by matching, not by the asset field.
   */
  async ledgerAssets(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('stp.ledger_balance')
      .select('currency')
      .distinct()
      .orderBy('currency')
      .execute();
    return rows.map((r) => r.currency);
  }

  async create(input: CreateCustomerDto, actor: AuditActor): Promise<Outcome<CustomerResponse>> {
    const actorId = this.actorId(actor);
    // UUIDv7 generated by the app (the guide, section 4): its high bits are a timestamp, so
    // ids sort by creation time.
    const customerId = randomUUID();

    if (await this.approvals.isRequired('CUSTOMER_CREATE')) {
      const taken = await this.db
        .selectFrom('customer.customer')
        .select('customer_id')
        .where('ledger_provider', '=', input.ledgerProvider)
        .where('ledger_cpty_org', '=', input.ledgerCptyOrg)
        .where('ledger_cpty_account', '=', input.ledgerCptyAccount)
        .executeTakeFirst();
      if (taken) throw new ApiError(409, 'DUPLICATE_LEDGER', DUPLICATE_LEDGER_MESSAGE);
      const requestId = await this.approvals.submitNow(
        { ...actor, userId: actorId },
        {
          type: 'CUSTOMER_CREATE',
          reason: this.reasonOf(input.reason),
          // Exactly the columns of the row this will become: the schema compares each key.
          proposed: {
            customer_id: customerId,
            customer_name: input.name,
            ledger_provider: input.ledgerProvider,
            ledger_cpty_org: input.ledgerCptyOrg,
            ledger_cpty_account: input.ledgerCptyAccount,
            status: 'ACTIVE',
            ...(input.note ? { note: input.note } : {}),
          },
        },
      );
      return { applied: false, requestId };
    }

    const row = await this.guard(() =>
      withTx(this.db, (tx) =>
        this.applyCreate(
          tx,
          {
            customerId,
            name: input.name,
            ledger: {
              provider: input.ledgerProvider,
              cptyOrg: input.ledgerCptyOrg,
              cptyAccount: input.ledgerCptyAccount,
            },
            note: input.note ?? null,
          },
          actorId,
          actor,
        ),
      ),
    );
    return { applied: true, value: toCustomerResponse(await this.withBalance(row)) };
  }

  /**
   * Makes the customer: the row, its change-log entry and the audit event, in the caller's
   * transaction. `actorId` is the maker; `actor` is who is acting now (the same person, or the
   * approver of a request, with `approvalRequestId`).
   */
  async applyCreate(
    tx: Tx,
    input: { customerId: string; name: string; ledger: Ledger; note: string | null },
    actorId: string,
    actor: AuditActor,
    approvalRequestId?: string,
  ): Promise<CustomerRow> {
    const created = await insertCustomer(tx, { ...input, actorId });
    await writeChangeLog(tx, {
      customerId: input.customerId,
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
      objectId: input.customerId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      after: created,
    });
    return created;
  }

  async update(
    customerId: string,
    dto: UpdateCustomerDto,
    actor: AuditActor,
  ): Promise<Outcome<CustomerResponse>> {
    const actorId = this.actorId(actor);
    const { reason, ...changes } = dto;

    /**
     * Refused rather than treated as a no-op. An empty patch would write a change-log row and
     * an audit event recording that nothing happened, and the customer book's history is the
     * one place where a row has to mean a change.
     *
     * Counted by DEFINED values, not by keys: `class-transformer` builds the DTO with every
     * declared property present and undefined, so `Object.keys` on an empty body is the full
     * field list and never zero.
     */
    const given = Object.values(changes).filter((v) => v !== undefined);
    if (given.length === 0) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }

    // Suspending or closing is the one change that never waits for a second person.
    const onlyStatus =
      changes.status !== undefined && given.length === 1 && changes.status !== 'ACTIVE';
    if (!onlyStatus && (await this.approvals.isRequired('CUSTOMER_UPDATE'))) {
      const before = await findCustomer(this.db, customerId);
      if (!before) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', `No customer with id ${customerId}.`);
      }
      const { proposed, previous } = requestedChange(toRowChanges(changes, before), before);
      const requestId = await this.approvals.submitNow(
        { ...actor, userId: actorId },
        {
          type: 'CUSTOMER_UPDATE',
          reason: this.reasonOf(reason),
          customerId,
          before: previous,
          proposed,
        },
      );
      return { applied: false, requestId };
    }

    const row = await this.guard(() =>
      withTx(this.db, (tx) => this.applyUpdate(tx, customerId, changes, actorId, actor)),
    );
    return { applied: true, value: toCustomerResponse(await this.withBalance(row)) };
  }

  /**
   * Changes the customer: the row, its change-log entry and the audit event, in the caller's
   * transaction. See `applyCreate` for who `actorId` and `actor` are.
   */
  async applyUpdate(
    tx: Tx,
    customerId: string,
    changes: Omit<UpdateCustomerDto, 'reason'>,
    actorId: string,
    actor: AuditActor,
    approvalRequestId?: string,
  ): Promise<CustomerRow> {
    // Read first, so the change log can say what the values WERE. That is most of why the
    // log exists: "it became X" without "it was Y" answers the easier half of the question.
    const before = await findCustomer(tx, customerId);
    if (!before) {
      throw new ApiError(404, 'CUSTOMER_NOT_FOUND', `No customer with id ${customerId}.`);
    }

    /**
     * A customer with a deposit still moving cannot be closed. NEW, PROCESSING and
     * WAITING_CONFIRM are all deposits somebody is yet to finish; closing the customer under
     * them would strand money that is already on its way to that account. Only DONE and
     * FAILED are over. Suspending is not refused: it holds the deposit at the match step
     * rather than ending the customer, and can be undone.
     */
    if (changes.status === 'CLOSED' && before.status !== 'CLOSED') {
      const open = await tx
        .selectFrom('stp.deposit_transaction')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('customer_id', '=', customerId)
        .where('status', 'not in', ['DONE', 'FAILED'])
        .executeTakeFirstOrThrow();
      if (Number(open.n) > 0) {
        throw new ApiError(
          409,
          'CUSTOMER_HAS_OPEN_DEPOSITS',
          `This customer has ${open.n} deposit(s) that are not Done or Failed yet. Finish or fail them first, then close the customer.`,
        );
      }
    }

    const after = await updateCustomer(tx, customerId, toRowChanges(changes, before), actorId);
    if (!after) {
      throw new ApiError(404, 'CUSTOMER_NOT_FOUND', `No customer with id ${customerId}.`);
    }

    await writeChangeLog(tx, {
      customerId,
      /**
       * `customer.dict_operation_type` separates DISABLE and ENABLE from UPDATE, and the
       * distinction is what makes "when was this customer suspended" answerable without
       * reading every row's data. CLOSED counts as DISABLE: neither it nor SUSPENDED may
       * be credited.
       */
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
      objectId: customerId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      before,
      after,
    });

    // A closed customer is a deleted one in waiting: its whitelist entries go with it, in the
    // same transaction, so there is never a moment when they still look usable.
    if (after.status === 'CLOSED' && before.status !== 'CLOSED') {
      await this.whitelist.disableOrphaned(tx, actorId, actor, customerId);
    }
    return after;
  }

  /**
   * Deletes a closed customer: the end of its life. Done by the cleanup job once the retention
   * time on the Access policy page has passed. The row stays (see the migration), but nothing
   * lists it and nothing can change it again.
   */
  async applyDelete(
    tx: Tx,
    customerId: string,
    actorId: string,
    actor: AuditActor,
  ): Promise<CustomerRow> {
    const before = await findCustomer(tx, customerId);
    if (!before) {
      throw new ApiError(404, 'CUSTOMER_NOT_FOUND', `No customer with id ${customerId}.`);
    }
    await this.whitelist.disableOrphaned(tx, actorId, actor, customerId);
    const after = await updateCustomer(tx, customerId, { status: 'DELETED' }, actorId);
    if (!after) {
      throw new ApiError(404, 'CUSTOMER_NOT_FOUND', `No customer with id ${customerId}.`);
    }
    await writeChangeLog(tx, {
      customerId,
      operation: 'DISABLE',
      operatorId: actorId,
      before,
      after,
    });
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_UPDATED',
      objectTable: OBJECT_TABLE,
      objectId: customerId,
      before,
      after,
    });
    return after;
  }

  /** A request needs a reason; a change made at once does not. */
  private reasonOf(reason: string | undefined): string {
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

  /** The row with the balances Integral last reported for its account. */
  private async withBalance(row: CustomerRow): Promise<CustomerRow> {
    const [withBalance] = await withBalances(this.db, [row]);
    return withBalance ?? row;
  }

  /** Database errors are the schema answering, not a fault. An unknown one is rethrown. */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
  }

  /** `customer.change_log.operator_id` is NOT NULL: every change has someone behind it. */
  private actorId(actor: AuditActor): string {
    if (!actor.userId) {
      throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    }
    return actor.userId;
  }
}

function operationFor(before: string, after: string): 'UPDATE' | 'DISABLE' | 'ENABLE' {
  if (before === after) return 'UPDATE';
  if (after !== 'ACTIVE') return 'DISABLE';
  return 'ENABLE';
}

/**
 * The patch in repository terms: the ledger as a whole, from the fields sent plus the ones kept.
 *
 * A ledger is three values that only mean something together, so one part may be corrected
 * alone — the other two come from the stored row. A customer that has no ledger yet must be
 * given all three at once.
 */
function toRowChanges(
  changes: Omit<UpdateCustomerDto, 'reason'>,
  before: CustomerRow,
): { name?: string; ledger?: Ledger; note?: string; status?: string } {
  const { ledgerProvider, ledgerCptyOrg, ledgerCptyAccount, ...rest } = changes;
  const plain = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  if (
    ledgerProvider === undefined &&
    ledgerCptyOrg === undefined &&
    ledgerCptyAccount === undefined
  ) {
    return plain;
  }

  const provider = ledgerProvider ?? before.ledger_provider;
  const cptyOrg = ledgerCptyOrg ?? before.ledger_cpty_org;
  const cptyAccount = ledgerCptyAccount ?? before.ledger_cpty_account;
  if (!provider || !cptyOrg || !cptyAccount) {
    throw new ApiError(
      400,
      'VALIDATION_FAILED',
      'This customer has no ledger yet: send ledgerProvider, ledgerCptyOrg and ledgerCptyAccount together.',
    );
  }
  return { ...plain, ledger: { provider, cptyOrg, cptyAccount } };
}
