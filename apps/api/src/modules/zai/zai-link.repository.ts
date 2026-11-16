import type { Queryable, Tx } from '../../common/db/db';
import type { ZaiEnvironment } from './zai-credential.repository';

export type ZaiLinkOrigin = 'CREATED' | 'LINKED';
export type ZaiVaStatus =
  'pending_activation' | 'active' | 'activation_failed' | 'disabled' | 'closed';

/** One customer's Zai user, with the customer's name, as the pages list it. */
export interface ZaiLinkRow {
  readonly link_id: string;
  readonly customer_id: string;
  readonly customer_name: string;
  readonly environment: ZaiEnvironment;
  readonly zai_user_id: string;
  readonly origin: ZaiLinkOrigin;
  readonly display_name: string | null;
  readonly wallet_account_id: string | null;
  readonly virtual_account_id: string | null;
  readonly va_routing_number: string | null;
  readonly va_account_number: string | null;
  readonly va_status: ZaiVaStatus | null;
  readonly bpay_biller_code: string | null;
  readonly bpay_crn: string | null;
  readonly verification_state: string | null;
  readonly held_state: boolean | null;
  readonly state_refreshed_at: Date | null;
  readonly created_at: Date;
  readonly created_by_name: string | null;
}

function select(q: Queryable) {
  return q
    .selectFrom('stp.zai_customer_link as l')
    .innerJoin('customer.customer as c', 'c.customer_id', 'l.customer_id')
    .leftJoin('iam.user_account as u', 'u.user_id', 'l.created_by')
    .select([
      'l.link_id',
      'l.customer_id',
      'c.customer_name',
      'l.environment',
      'l.zai_user_id',
      'l.origin',
      'l.display_name',
      'l.wallet_account_id',
      'l.virtual_account_id',
      'l.va_routing_number',
      'l.va_account_number',
      'l.va_status',
      'l.bpay_biller_code',
      'l.bpay_crn',
      'l.verification_state',
      'l.held_state',
      'l.state_refreshed_at',
      'l.created_at',
      'u.display_name as created_by_name',
    ]);
}

/** The links of one environment, newest first. */
export async function listLinks(
  q: Queryable,
  environment: ZaiEnvironment,
): Promise<readonly ZaiLinkRow[]> {
  const rows = await select(q)
    .where('l.environment', '=', environment)
    .orderBy('l.created_at', 'desc')
    .execute();
  return rows as ZaiLinkRow[];
}

/** One link. `forUpdate` locks its row only (the joins are on the nullable side). */
export async function findLink(
  q: Queryable,
  linkId: string,
  options: { forUpdate?: boolean } = {},
): Promise<ZaiLinkRow | null> {
  let query = select(q).where('l.link_id', '=', linkId);
  if (options.forUpdate) query = query.forUpdate('l');
  return ((await query.executeTakeFirst()) as ZaiLinkRow | undefined) ?? null;
}

export async function findLinkByCustomer(
  q: Queryable,
  customerId: string,
  environment: ZaiEnvironment,
): Promise<ZaiLinkRow | null> {
  const row = await select(q)
    .where('l.customer_id', '=', customerId)
    .where('l.environment', '=', environment)
    .executeTakeFirst();
  return (row as ZaiLinkRow | undefined) ?? null;
}

export async function findLinkByZaiUser(
  q: Queryable,
  zaiUserId: string,
  environment: ZaiEnvironment,
): Promise<ZaiLinkRow | null> {
  const row = await select(q)
    .where('l.zai_user_id', '=', zaiUserId)
    .where('l.environment', '=', environment)
    .executeTakeFirst();
  return (row as ZaiLinkRow | undefined) ?? null;
}

/** The link that already owns this wallet, if any (a wallet belongs to one customer). */
export async function findLinkByWallet(
  q: Queryable,
  walletAccountId: string,
  environment: ZaiEnvironment,
): Promise<ZaiLinkRow | null> {
  const row = await select(q)
    .where('l.wallet_account_id', '=', walletAccountId)
    .where('l.environment', '=', environment)
    .executeTakeFirst();
  return (row as ZaiLinkRow | undefined) ?? null;
}

export interface CustomerHead {
  readonly customer_id: string;
  readonly customer_name: string;
  readonly status: string;
}

export async function findCustomer(q: Queryable, customerId: string): Promise<CustomerHead | null> {
  const row = await q
    .selectFrom('customer.customer')
    .select(['customer_id', 'customer_name', 'status'])
    .where('customer_id', '=', customerId)
    .executeTakeFirst();
  return row ?? null;
}

/**
 * Active customers that have no Zai user in this environment yet, for the "add" drawer. `search`
 * matches the name, ignoring case. Capped, so a large customer list never reaches the browser.
 */
export async function listUnlinkedCustomers(
  q: Queryable,
  environment: ZaiEnvironment,
  search: string | null,
  limit: number,
): Promise<readonly CustomerHead[]> {
  let query = q
    .selectFrom('customer.customer as c')
    .select(['c.customer_id', 'c.customer_name', 'c.status'])
    .where('c.status', '=', 'ACTIVE')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('stp.zai_customer_link as l')
            .select('l.link_id')
            .whereRef('l.customer_id', '=', 'c.customer_id')
            .where('l.environment', '=', environment),
        ),
      ),
    );
  if (search) {
    const escaped = search.replace(/[\\%_]/g, (m) => `\\${m}`);
    query = query.where('c.customer_name', 'ilike', `%${escaped}%`);
  }
  return query.orderBy('c.customer_name').limit(limit).execute();
}

/**
 * How many deposits already name one of these wallets as the receiving account. They arrived before
 * the wallet was claimed, so they are not matched to the customer; the count is a hint that the
 * operator is claiming the right wallet.
 */
export async function countDepositsToWallets(
  q: Queryable,
  walletAccountIds: readonly string[],
): Promise<number> {
  if (walletAccountIds.length === 0) return 0;
  const row = await q
    .selectFrom('stp.deposit_transaction')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('receiving_account', 'in', [...walletAccountIds])
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export interface BpayCols {
  readonly billerCode: string;
  readonly crn: string;
}

export interface LinkInsert {
  readonly linkId: string;
  readonly customerId: string;
  readonly environment: ZaiEnvironment;
  readonly zaiUserId: string;
  readonly origin: ZaiLinkOrigin;
  readonly displayName: string | null;
  readonly walletAccountId: string | null;
  readonly virtualAccount: VirtualAccountCols | null;
  readonly bpay: BpayCols | null;
  readonly verificationState: string | null;
  readonly heldState: boolean | null;
  readonly actorId: string;
}

export interface VirtualAccountCols {
  readonly id: string;
  readonly routingNumber: string;
  readonly accountNumber: string;
  readonly status: ZaiVaStatus;
}

export async function insertLink(tx: Tx, w: LinkInsert): Promise<void> {
  await tx
    .insertInto('stp.zai_customer_link')
    .values({
      link_id: w.linkId,
      customer_id: w.customerId,
      environment: w.environment,
      zai_user_id: w.zaiUserId,
      origin: w.origin,
      display_name: w.displayName,
      wallet_account_id: w.walletAccountId,
      virtual_account_id: w.virtualAccount?.id ?? null,
      va_routing_number: w.virtualAccount?.routingNumber ?? null,
      va_account_number: w.virtualAccount?.accountNumber ?? null,
      va_status: w.virtualAccount?.status ?? null,
      bpay_biller_code: w.bpay?.billerCode ?? null,
      bpay_crn: w.bpay?.crn ?? null,
      verification_state: w.verificationState,
      held_state: w.heldState,
      state_refreshed_at: new Date(),
      created_by: w.actorId,
    })
    .execute();
}

export interface LinkUpdate {
  readonly displayName: string | null;
  readonly walletAccountId: string | null;
  readonly virtualAccount: VirtualAccountCols | null;
  readonly bpay: BpayCols | null;
  readonly verificationState: string | null;
  readonly heldState: boolean | null;
}

/** Writes what was last read from Zai, and when. */
export async function updateLinkFromZai(tx: Tx, linkId: string, w: LinkUpdate): Promise<void> {
  await tx
    .updateTable('stp.zai_customer_link')
    .set({
      display_name: w.displayName,
      wallet_account_id: w.walletAccountId,
      virtual_account_id: w.virtualAccount?.id ?? null,
      va_routing_number: w.virtualAccount?.routingNumber ?? null,
      va_account_number: w.virtualAccount?.accountNumber ?? null,
      va_status: w.virtualAccount?.status ?? null,
      bpay_biller_code: w.bpay?.billerCode ?? null,
      bpay_crn: w.bpay?.crn ?? null,
      verification_state: w.verificationState,
      held_state: w.heldState,
      state_refreshed_at: new Date(),
    })
    .where('link_id', '=', linkId)
    .execute();
}

export async function deleteLink(tx: Tx, linkId: string): Promise<void> {
  await tx.deleteFrom('stp.zai_customer_link').where('link_id', '=', linkId).execute();
}
