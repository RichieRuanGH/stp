import { Inject, Injectable } from '@nestjs/common';
import {
  ZaiApiError,
  ZaiAuthError,
  ZaiNetworkError,
  type ZaiBpayDetails,
  type ZaiClient,
  type ZaiUser,
  type ZaiVirtualAccount,
  type ZaiWalletAccount,
} from '@stp/zai-client';
import { uuidv7 } from 'uuidv7';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import type { CreateZaiUserDto, LinkZaiUserDto, LookupZaiUserDto } from './zai-link.dto';
import type { ZaiEnvironment } from './zai-credential.repository';
import {
  countDepositsToWallets,
  deleteLink,
  findCustomer,
  findLink,
  findLinkByCustomer,
  findLinkByWallet,
  findLinkByZaiUser,
  insertLink,
  listLinks,
  listUnlinkedCustomers,
  updateLinkFromZai,
  type CustomerHead,
  type BpayCols,
  type VirtualAccountCols,
  type ZaiLinkRow,
  type ZaiVaStatus,
} from './zai-link.repository';
import type {
  ZaiBpayView,
  ZaiCustomerOptionsResponse,
  ZaiLinkDetailResponse,
  ZaiLinkListResponse,
  ZaiLinkResponse,
  ZaiLookupResponse,
  ZaiUserFacts,
  ZaiVirtualAccountView,
  ZaiWalletView,
} from './zai-link.response';
import { ZaiClientSource } from './zai-client-source';
import { receivingBlock } from './zai-receiving';

const TABLE = 'stp.zai_customer_link';
const UNLINKED_CUSTOMER_LIMIT = 50;

interface Connected {
  readonly client: ZaiClient;
  readonly environment: ZaiEnvironment;
}

/** What Zai holds about one user: the user, its wallets, and the virtual account of each. */
interface Inspected {
  readonly user: ZaiUser;
  readonly wallets: ReadonlyArray<{
    readonly wallet: ZaiWalletAccount;
    readonly virtualAccount: ZaiVirtualAccount | null;
  }>;
  /** Why virtual accounts could not be read, if so. */
  readonly virtualAccountsNote: string | null;
}

/**
 * Which Zai user belongs to which customer, and the pay-in accounts of that user.
 *
 * A customer's Zai user is either created here or an existing one is claimed (linked). Either way a
 * row in `stp.zai_customer_link` records it, keyed by environment, and the pages show what was last
 * read from Zai. Every Zai call goes through `ZaiClientSource`: with no credential switched on there
 * is no client and nothing here can run.
 *
 * Two rules sit above the rest. A Zai user's pay-in details are only shown, and a virtual account is
 * only created, once Zai has approved the user and the user is not on hold (`receivingBlock`); the
 * state is read from Zai at that moment, never taken from the cache. And nothing here changes or
 * closes anything on Zai beyond creating the user and the virtual account: unlinking only forgets.
 */
@Injectable()
export class ZaiLinkService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly zai: ZaiClientSource,
  ) {}

  // --- reading ---------------------------------------------------------------------------------

  async list(): Promise<ZaiLinkListResponse> {
    const current = await this.zai.current();
    if (current.origin.source === 'NONE') {
      return { connected: false, environment: null, credentialName: null, links: [] };
    }
    const rows = await listLinks(this.db, current.origin.environment);
    return {
      connected: true,
      environment: current.origin.environment,
      credentialName: current.origin.name,
      links: rows.map((r) => toView(r)),
    };
  }

  /** Active customers without a Zai user in the environment in use, for the add drawer. */
  async unlinkedCustomers(search: string | null): Promise<ZaiCustomerOptionsResponse> {
    const { environment } = await this.connect();
    const rows = await listUnlinkedCustomers(
      this.db,
      environment,
      search?.trim() || null,
      UNLINKED_CUSTOMER_LIMIT,
    );
    return {
      customers: rows.map((c) => ({ customerId: c.customer_id, customerName: c.customer_name })),
    };
  }

  /** The whole record, read live from Zai. Writes nothing. */
  async detail(linkId: string): Promise<ZaiLinkDetailResponse> {
    const { client, row } = await this.forLink(linkId);
    const inspected = await this.inspect(client, row.zai_user_id, row.virtual_account_id);
    const facts = userFacts(inspected.user);
    const block = receivingBlock(facts.verificationState, facts.heldState);
    const wallets = await this.walletViews(
      row.environment,
      inspected,
      row.wallet_account_id,
      block,
    );

    let bpay: ZaiBpayView | null = null;
    let bpayNote: string | null = null;
    if (block) {
      bpayNote = block;
    } else if (row.wallet_account_id) {
      try {
        bpay = readBpay(await client.walletAccounts.bpayDetails(row.wallet_account_id));
      } catch (e) {
        if (!(e instanceof ZaiApiError)) throw toApiError(e);
        bpayNote = `BPAY details could not be read: ${e.message}`;
      }
    }
    return {
      link: toView(row, { verificationState: facts.verificationState, heldState: facts.heldState }),
      user: facts,
      wallets,
      bpay,
      bpayNote,
      readAt: new Date().toISOString(),
    };
  }

  /** What Zai holds about a user, before an operator claims it for a customer. Writes nothing. */
  async lookup(input: LookupZaiUserDto): Promise<ZaiLookupResponse> {
    const { client, environment } = await this.connect();
    await this.customerOrThrow(input.customerId);
    const inspected = await this.inspect(client, input.zaiUserId, null, {
      missingIsNotFound: true,
    });
    const facts = userFacts(inspected.user);
    const block = receivingBlock(facts.verificationState, facts.heldState);
    const owner = await findLinkByZaiUser(this.db, input.zaiUserId, environment);
    const mine = await findLinkByCustomer(this.db, input.customerId, environment);
    return {
      user: facts,
      wallets: await this.walletViews(environment, inspected, null, block),
      canReceive: block === null,
      receiveBlockedReason: block,
      alreadyLinkedTo: owner
        ? { customerId: owner.customer_id, customerName: owner.customer_name }
        : null,
      customerAlreadyLinked: mine !== null,
      virtualAccountsNote: inspected.virtualAccountsNote,
    };
  }

  // --- writing ---------------------------------------------------------------------------------

  /**
   * Creates the customer's Zai user and records it. The Zai user id is fixed by the customer
   * (`stp-cust-<customer id>`), so a try that stopped after Zai created the user is finished by
   * trying again: Zai answers that the id exists, and the user is picked up. Nothing is stored
   * until the user and its wallet have been read, so there is no half-finished row.
   */
  async create(input: CreateZaiUserDto, actor: AuditActor): Promise<ZaiLinkResponse> {
    const actorId = requireUser(actor);
    const { client, environment } = await this.connect();
    const customer = await this.customerOrThrow(input.customerId);
    await this.refuseIfCustomerLinked(customer, environment);

    const zaiUserId = `stp-cust-${input.customerId}`;
    let user: ZaiUser;
    try {
      user = (
        await client.users.create({
          id: zaiUserId,
          email: input.email,
          first_name: input.firstName,
          last_name: input.lastName,
          country: input.country ?? 'AUS',
        })
      ).users;
    } catch (e) {
      if (!(e instanceof ZaiApiError) || !e.isClientError) throw toApiError(e);
      // Zai refused: most likely the id exists from an earlier try. Pick that user up if it is there.
      const existing = await client.users.show(zaiUserId).then(
        (r) => r.users,
        () => null,
      );
      if (!existing) throw toApiError(e);
      user = existing;
    }

    const wallets = await this.readWallets(client, zaiUserId);
    const linkId = uuidv7();
    const facts = userFacts(user);
    // Read before the transaction opens: no call to Zai while rows are locked.
    const bpay = await this.bpayFor(client, wallets[0]?.id ?? null, facts, null);
    try {
      await withTx(this.db, async (tx) => {
        await insertLink(tx, {
          linkId,
          customerId: input.customerId,
          environment,
          zaiUserId,
          origin: 'CREATED',
          displayName: facts.name,
          walletAccountId: wallets[0]?.id ?? null,
          virtualAccount: null,
          bpay,
          verificationState: facts.verificationState,
          heldState: facts.heldState,
          actorId,
        });
        const row = (await findLink(tx, linkId)) as ZaiLinkRow;
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_CREATED',
          objectTable: TABLE,
          objectId: linkId,
          after: snapshot(row),
          detail: { how: 'created at Zai' },
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'ZAI_CALLED',
          objectTable: TABLE,
          objectId: linkId,
          detail: {
            call: 'POST /users, GET /users/:id/wallet_accounts',
            purpose: 'create a Zai user for a customer',
            environment,
          },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return toView((await findLink(this.db, linkId)) as ZaiLinkRow);
  }

  /** Claims a Zai user that already exists for this customer. */
  async link(input: LinkZaiUserDto, actor: AuditActor): Promise<ZaiLinkResponse> {
    const actorId = requireUser(actor);
    const { client, environment } = await this.connect();
    const customer = await this.customerOrThrow(input.customerId);
    await this.refuseIfCustomerLinked(customer, environment);
    const owner = await findLinkByZaiUser(this.db, input.zaiUserId, environment);
    if (owner) {
      throw new ApiError(
        409,
        'ZAI_USER_ALREADY_LINKED',
        `This Zai user is already linked to ${owner.customer_name}.`,
        { details: { customerId: owner.customer_id } },
      );
    }

    const inspected = await this.inspect(client, input.zaiUserId, null, {
      missingIsNotFound: true,
    });
    const chosen = this.chooseWallet(inspected, input.walletAccountId);
    if (chosen) {
      const taken = await findLinkByWallet(this.db, chosen.wallet.id, environment);
      if (taken) {
        throw new ApiError(
          409,
          'ZAI_WALLET_ALREADY_LINKED',
          `This wallet already belongs to ${taken.customer_name}.`,
          { details: { customerId: taken.customer_id } },
        );
      }
    }
    const facts = userFacts(inspected.user);
    const bpay = await this.bpayFor(client, chosen?.wallet.id ?? null, facts, null);
    const linkId = uuidv7();
    try {
      await withTx(this.db, async (tx) => {
        await insertLink(tx, {
          linkId,
          customerId: input.customerId,
          environment,
          zaiUserId: input.zaiUserId,
          origin: 'LINKED',
          displayName: facts.name,
          walletAccountId: chosen?.wallet.id ?? null,
          virtualAccount: chosen?.virtualAccount ? vaCols(chosen.virtualAccount) : null,
          bpay,
          verificationState: facts.verificationState,
          heldState: facts.heldState,
          actorId,
        });
        const row = (await findLink(tx, linkId)) as ZaiLinkRow;
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_CREATED',
          objectTable: TABLE,
          objectId: linkId,
          after: snapshot(row),
          detail: { how: 'linked an existing Zai user' },
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'ZAI_CALLED',
          objectTable: TABLE,
          objectId: linkId,
          detail: {
            call: 'GET /users/:id, GET /users/:id/wallet_accounts, GET virtual accounts',
            purpose: 'link an existing Zai user',
            environment,
          },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return toView((await findLink(this.db, linkId)) as ZaiLinkRow);
  }

  /** Reads the user, wallet and virtual account from Zai again and stores what it finds. */
  async refresh(linkId: string, actor: AuditActor): Promise<ZaiLinkResponse> {
    requireUser(actor);
    const { client, row } = await this.forLink(linkId);
    const inspected = await this.inspect(client, row.zai_user_id, row.virtual_account_id);
    const facts = userFacts(inspected.user);
    const mine =
      inspected.wallets.find((w) => w.wallet.id === row.wallet_account_id) ?? inspected.wallets[0];
    const va: VirtualAccountCols | null = mine?.virtualAccount
      ? vaCols(mine.virtualAccount)
      : inspected.virtualAccountsNote
        ? vaColsOf(row)
        : null;
    const walletId = mine?.wallet.id ?? row.wallet_account_id;
    const bpay = await this.bpayFor(client, walletId, facts, bpayColsOf(row));

    await this.writeFromZai(
      row,
      actor,
      {
        displayName: facts.name ?? row.display_name,
        walletAccountId: walletId,
        virtualAccount: va,
        bpay,
        verificationState: facts.verificationState,
        heldState: facts.heldState,
      },
      {
        call: 'GET /users/:id, wallet accounts, virtual accounts, BPAY details',
        purpose: 'refresh',
        ...(inspected.virtualAccountsNote
          ? { virtualAccountsNote: inspected.virtualAccountsNote }
          : {}),
      },
    );
    return toView((await findLink(this.db, linkId)) as ZaiLinkRow);
  }

  /**
   * Creates the virtual account (BSB and account number) of this customer's wallet. Refused unless
   * Zai approves the user right now and the user is not on hold. Zai answers 202 and the account
   * is `pending_activation` until a refresh shows `active`.
   */
  async createVirtualAccount(linkId: string, actor: AuditActor): Promise<ZaiLinkResponse> {
    requireUser(actor);
    const { client, row } = await this.forLink(linkId);
    if (!row.wallet_account_id) {
      throw new ApiError(
        409,
        'ZAI_NO_WALLET',
        'This Zai user has no wallet yet. Refresh it first.',
      );
    }
    const userNow = userFacts((await call(() => client.users.show(row.zai_user_id))).users);
    const block = receivingBlock(userNow.verificationState, userNow.heldState);
    if (block) {
      throw new ApiError(409, 'ZAI_USER_NOT_APPROVED', block, {
        details: { verificationState: userNow.verificationState, heldState: userNow.heldState },
      });
    }
    const existing = pickVirtualAccount(
      (await call(() => client.virtualAccounts.listForWallet(row.wallet_account_id as string)))
        .virtual_accounts,
    );
    const va =
      existing ??
      (await call(() =>
        client.virtualAccounts.create(row.wallet_account_id as string, {
          account_name: row.customer_name.slice(0, 140),
        }),
      ));

    await this.writeFromZai(
      row,
      actor,
      {
        displayName: userNow.name ?? row.display_name,
        walletAccountId: row.wallet_account_id,
        virtualAccount: vaCols(va),
        bpay: bpayColsOf(row),
        verificationState: userNow.verificationState,
        heldState: userNow.heldState,
      },
      {
        call: existing ? 'GET virtual accounts' : 'POST /wallet_accounts/:id/virtual_accounts',
        purpose: existing ? 'found the virtual account already there' : 'create a virtual account',
      },
    );
    return toView((await findLink(this.db, linkId)) as ZaiLinkRow);
  }

  /** Forgets the link. Nothing on Zai is touched. */
  async unlink(linkId: string, actor: AuditActor): Promise<ZaiLinkListResponse> {
    requireUser(actor);
    try {
      await withTx(this.db, async (tx) => {
        const row = await findLink(tx, linkId, { forUpdate: true });
        if (!row) throw notFound();
        await deleteLink(tx, linkId);
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_DELETED',
          objectTable: TABLE,
          objectId: linkId,
          before: snapshot(row),
          detail: {
            note: 'only the link was removed; the Zai user, wallet and virtual account are untouched',
          },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return this.list();
  }

  // --- helpers ---------------------------------------------------------------------------------

  /** The Zai client in use and its environment; a clear refusal when no credential is on. */
  private async connect(): Promise<Connected> {
    const current = await this.zai.current();
    if (!current.client || current.origin.source === 'NONE') {
      throw new ApiError(
        409,
        'ZAI_NOT_CONNECTED',
        'No valid Zai credential is switched on. Check the Zai configuration page.',
        current.problem ? { details: { problem: current.problem } } : {},
      );
    }
    return { client: current.client, environment: current.origin.environment };
  }

  /** A link, plus the client for its environment. A link of the other environment is refused. */
  private async forLink(linkId: string): Promise<Connected & { row: ZaiLinkRow }> {
    const row = await findLink(this.db, linkId);
    if (!row) throw notFound();
    const connected = await this.connect();
    if (row.environment !== connected.environment) {
      throw new ApiError(
        409,
        'ZAI_ENVIRONMENT_MISMATCH',
        `This record belongs to ${row.environment}. Switch on a ${row.environment} credential to work with it.`,
      );
    }
    return { ...connected, row };
  }

  private async customerOrThrow(customerId: string): Promise<CustomerHead> {
    const customer = await findCustomer(this.db, customerId);
    if (!customer) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'No such customer.');
    return customer;
  }

  private async refuseIfCustomerLinked(customer: CustomerHead, environment: ZaiEnvironment) {
    const mine = await findLinkByCustomer(this.db, customer.customer_id, environment);
    if (mine) {
      throw new ApiError(
        409,
        'CUSTOMER_ALREADY_LINKED',
        `${customer.customer_name} already has a Zai user in ${environment}. Unlink it first to use another.`,
        { details: { linkId: mine.link_id } },
      );
    }
    if (customer.status !== 'ACTIVE') {
      throw new ApiError(
        409,
        'CUSTOMER_NOT_ACTIVE',
        'Only an active customer can be given a Zai user.',
      );
    }
  }

  /** The Zai user, its wallets, and the virtual account of each. */
  private async inspect(
    client: ZaiClient,
    zaiUserId: string,
    knownVirtualAccountId: string | null,
    options: { missingIsNotFound?: boolean } = {},
  ): Promise<Inspected> {
    let user: ZaiUser;
    try {
      user = (await client.users.show(zaiUserId)).users;
    } catch (e) {
      if (options.missingIsNotFound && e instanceof ZaiApiError && e.status === 404) {
        throw new ApiError(
          404,
          'ZAI_USER_NOT_FOUND',
          'Zai has no user with this id (in the environment in use).',
        );
      }
      throw toApiError(e);
    }
    const wallets = await this.readWallets(client, zaiUserId);
    let note: string | null = null;
    const out: Array<{ wallet: ZaiWalletAccount; virtualAccount: ZaiVirtualAccount | null }> = [];
    for (const wallet of wallets) {
      let va: ZaiVirtualAccount | null = null;
      try {
        if (knownVirtualAccountId) {
          const shown = await client.virtualAccounts.show(knownVirtualAccountId).catch(() => null);
          if (shown && shown.wallet_account_id === wallet.id) va = shown;
        }
        if (!va)
          va = pickVirtualAccount(
            (await client.virtualAccounts.listForWallet(wallet.id)).virtual_accounts,
          );
      } catch (e) {
        if (!(e instanceof ZaiApiError)) throw toApiError(e);
        note = `Virtual accounts could not be read: ${e.message}`;
      }
      out.push({ wallet, virtualAccount: va });
    }
    return { user, wallets: out, virtualAccountsNote: note };
  }

  private async readWallets(client: ZaiClient, zaiUserId: string): Promise<ZaiWalletAccount[]> {
    const answer = await call(() => client.users.walletAccounts(zaiUserId));
    const w = answer.wallet_accounts;
    return Array.isArray(w) ? w : w ? [w] : [];
  }

  /** The wallet to link through: the one asked for, the only one, or a refusal to guess. */
  private chooseWallet(inspected: Inspected, asked: string | undefined) {
    if (asked) {
      const found = inspected.wallets.find((w) => w.wallet.id === asked);
      if (!found)
        throw new ApiError(
          422,
          'ZAI_WALLET_NOT_OF_USER',
          'That wallet does not belong to this Zai user.',
        );
      return found;
    }
    if (inspected.wallets.length > 1) {
      throw new ApiError(
        422,
        'ZAI_WALLET_CHOICE_REQUIRED',
        'This Zai user has more than one wallet: choose one.',
        {
          details: { wallets: inspected.wallets.map((w) => w.wallet.id) },
        },
      );
    }
    return inspected.wallets[0] ?? null;
  }

  private async walletViews(
    environment: ZaiEnvironment,
    inspected: Inspected,
    linkedWalletId: string | null,
    block: string | null,
  ): Promise<ZaiWalletView[]> {
    const views: ZaiWalletView[] = [];
    for (const { wallet, virtualAccount } of inspected.wallets) {
      const owner = await findLinkByWallet(this.db, wallet.id, environment);
      views.push({
        id: wallet.id,
        currency: wallet.currency ?? null,
        balance: typeof wallet.balance === 'number' ? wallet.balance : null,
        linked: wallet.id === linkedWalletId,
        linkedToCustomer: owner?.customer_name ?? null,
        depositsReceived: await countDepositsToWallets(this.db, [wallet.id]),
        virtualAccount: virtualAccount
          ? vaView(
              virtualAccount.id,
              virtualAccount.status,
              virtualAccount.routing_number,
              virtualAccount.account_number,
              block === null,
            )
          : null,
      });
    }
    return views;
  }

  /**
   * The wallet's BPAY biller code and CRN. Read only for a user Zai approves (there is nothing to
   * show before then, and the console is never sent them). When it cannot be read, or the user is not
   * approved, what was stored before stays.
   */
  private async bpayFor(
    client: ZaiClient,
    walletId: string | null,
    facts: ZaiUserFacts,
    previous: BpayCols | null,
  ): Promise<BpayCols | null> {
    if (!walletId || receivingBlock(facts.verificationState, facts.heldState)) return previous;
    try {
      const read = readBpay(await client.walletAccounts.bpayDetails(walletId));
      return read.billerCode && read.crn
        ? { billerCode: read.billerCode, crn: read.crn }
        : previous;
    } catch (e) {
      if (e instanceof ZaiApiError) return previous;
      throw toApiError(e);
    }
  }

  /** Stores what was read from Zai for a link, with the audit events the table insists on. */
  private async writeFromZai(
    row: ZaiLinkRow,
    actor: AuditActor,
    next: Parameters<typeof updateLinkFromZai>[2],
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      await withTx(this.db, async (tx) => {
        const before = await findLink(tx, row.link_id, { forUpdate: true });
        if (!before) throw notFound();
        await updateLinkFromZai(tx, row.link_id, next);
        const after = (await findLink(tx, row.link_id)) as ZaiLinkRow;
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_UPDATED',
          objectTable: TABLE,
          objectId: row.link_id,
          before: snapshot(before),
          after: snapshot(after),
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'ZAI_CALLED',
          objectTable: TABLE,
          objectId: row.link_id,
          detail: { ...detail, environment: row.environment },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
  }
}

// --- pure helpers ------------------------------------------------------------------------------

const notFound = () => new ApiError(404, 'ZAI_LINK_NOT_FOUND', 'No such Zai user link.');

function requireUser(actor: AuditActor): string {
  if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
  return actor.userId;
}

/** Runs one Zai call, turning Zai's errors into the API's. */
async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toApiError(e);
  }
}

/** Zai's errors as the API's. The messages carry no token or credential. */
function toApiError(e: unknown): unknown {
  if (e instanceof ApiError) return e;
  if (e instanceof ZaiNetworkError) {
    return new ApiError(502, 'ZAI_UNREACHABLE', 'Zai could not be reached. Try again shortly.');
  }
  if (e instanceof ZaiAuthError) {
    return new ApiError(
      502,
      'ZAI_AUTH_FAILED',
      'Zai refused the credential in use. Check the Zai configuration page.',
    );
  }
  if (e instanceof ZaiApiError) {
    const code =
      e.status === 404 ? 'ZAI_NOT_FOUND' : e.status === 409 ? 'ZAI_CONFLICT' : 'ZAI_REQUEST_FAILED';
    const status = e.status === 404 ? 404 : e.status === 409 ? 409 : 502;
    return new ApiError(status, code, e.message, { details: { zaiStatus: e.status } });
  }
  return e;
}

/** The virtual account that counts: the active one, else one still being activated. */
export function pickVirtualAccount(
  list: readonly ZaiVirtualAccount[] | undefined,
): ZaiVirtualAccount | null {
  const all = list ?? [];
  return (
    all.find((v) => v.status === 'active') ??
    all.find((v) => v.status === 'pending_activation') ??
    null
  );
}

function vaCols(v: ZaiVirtualAccount): VirtualAccountCols {
  return {
    id: v.id,
    routingNumber: v.routing_number,
    accountNumber: v.account_number,
    status: v.status as ZaiVaStatus,
  };
}

function vaColsOf(row: ZaiLinkRow): VirtualAccountCols | null {
  return row.virtual_account_id && row.va_routing_number && row.va_account_number && row.va_status
    ? {
        id: row.virtual_account_id,
        routingNumber: row.va_routing_number,
        accountNumber: row.va_account_number,
        status: row.va_status,
      }
    : null;
}

function bpayColsOf(row: ZaiLinkRow): BpayCols | null {
  return row.bpay_biller_code && row.bpay_crn
    ? { billerCode: row.bpay_biller_code, crn: row.bpay_crn }
    : null;
}

function vaView(
  id: string,
  status: string,
  bsb: string,
  accountNumber: string,
  mayShow: boolean,
): ZaiVirtualAccountView {
  return { id, status, bsb: mayShow ? bsb : null, accountNumber: mayShow ? accountNumber : null };
}

export function userFacts(user: ZaiUser): ZaiUserFacts {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return {
    id: user.id,
    name: name || null,
    email: user.email ?? null,
    verificationState: user.verification_state ?? null,
    heldState: typeof user.held_state === 'boolean' ? user.held_state : null,
  };
}

/** BPAY details from Zai's answer: `wallet_accounts.bpay_details.{biller_code, reference}`. */
export function readBpay(answer: ZaiBpayDetails): ZaiBpayView {
  const details = answer.wallet_accounts?.bpay_details;
  const text = (v: unknown): string | null =>
    typeof v === 'string' || typeof v === 'number' ? String(v) : null;
  return { billerCode: text(details?.biller_code), crn: text(details?.reference) };
}

/** The pages' view of a link. `override` is a state read live, used instead of the stored one. */
function toView(
  row: ZaiLinkRow,
  override?: { verificationState: string | null; heldState: boolean | null },
): ZaiLinkResponse {
  const verificationState = override ? override.verificationState : row.verification_state;
  const heldState = override ? override.heldState : row.held_state;
  const block = receivingBlock(verificationState, heldState);
  const va = vaColsOf(row);
  return {
    linkId: row.link_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    environment: row.environment,
    zaiUserId: row.zai_user_id,
    origin: row.origin,
    displayName: row.display_name,
    verificationState,
    heldState,
    canReceive: block === null,
    receiveBlockedReason: block,
    walletAccountId: row.wallet_account_id,
    virtualAccount: va
      ? vaView(va.id, va.status, va.routingNumber, va.accountNumber, block === null)
      : null,
    bpay: block === null ? bpayColsOf(row) : null,
    canCreateVirtualAccount:
      block === null &&
      row.wallet_account_id !== null &&
      (va === null ||
        va.status === 'activation_failed' ||
        va.status === 'disabled' ||
        va.status === 'closed'),
    stateRefreshedAt: row.state_refreshed_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by_name,
  };
}

/** What goes to the audit log about a link. The BSB and account number are not secrets, but are left out. */
function snapshot(row: ZaiLinkRow) {
  return {
    customerId: row.customer_id,
    environment: row.environment,
    zaiUserId: row.zai_user_id,
    origin: row.origin,
    walletAccountId: row.wallet_account_id,
    virtualAccountId: row.virtual_account_id,
    virtualAccountStatus: row.va_status,
    verificationState: row.verification_state,
    heldState: row.held_state,
  };
}
