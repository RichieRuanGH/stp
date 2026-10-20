import type { Queryable, Tx } from '../../common/db/db';

export interface RooRooConnectionRow {
  readonly base_url: string;
  readonly login_org: string;
  readonly username: string;
  /** Sealed (`v1:…`). Read only by the code that signs in to Integral. */
  readonly password_enc: string;
  /** Sealed (`v1:…`). Read only by the code that signs in to Integral. */
  readonly totp_secret_enc: string;
  readonly password_changed_at: Date;
  readonly totp_changed_at: Date;
  readonly enabled: boolean;
  readonly updated_at: Date;
  readonly updated_by: string;
  readonly updated_by_name: string | null;
}

/** The one connection, or null before it has been saved. `forUpdate` locks it for a change. */
export async function findConnection(
  q: Queryable,
  options: { forUpdate?: boolean } = {},
): Promise<RooRooConnectionRow | null> {
  let query = q
    .selectFrom('stp.rooroo_connection as c')
    .leftJoin('iam.user_account as u', 'u.user_id', 'c.updated_by')
    .select([
      'c.base_url',
      'c.login_org',
      'c.username',
      'c.password_enc',
      'c.totp_secret_enc',
      'c.password_changed_at',
      'c.totp_changed_at',
      'c.enabled',
      'c.updated_at',
      'c.updated_by',
      'u.display_name as updated_by_name',
    ])
    .where('c.connection_id', '=', 1);
  // Locks the connection row only. A bare FOR UPDATE would also try to lock the user row on the
  // nullable side of the join, which PostgreSQL refuses outright.
  if (options.forUpdate) query = query.forUpdate('c');
  const row = await query.executeTakeFirst();
  return (row as RooRooConnectionRow | undefined) ?? null;
}

export interface ConnectionWrite {
  readonly baseUrl: string;
  readonly loginOrg: string;
  readonly username: string;
  readonly passwordEnc: string;
  readonly totpSecretEnc: string;
  readonly passwordChangedAt: Date;
  readonly totpChangedAt: Date;
  readonly enabled: boolean;
  readonly actorId: string;
}

export async function saveConnection(tx: Tx, w: ConnectionWrite): Promise<void> {
  const values = {
    base_url: w.baseUrl,
    login_org: w.loginOrg,
    username: w.username,
    password_enc: w.passwordEnc,
    totp_secret_enc: w.totpSecretEnc,
    password_changed_at: w.passwordChangedAt,
    totp_changed_at: w.totpChangedAt,
    enabled: w.enabled,
    updated_at: new Date(),
    updated_by: w.actorId,
  };
  await tx
    .insertInto('stp.rooroo_connection')
    .values({ connection_id: 1, ...values })
    .onConflict((oc) => oc.column('connection_id').doUpdateSet(values))
    .execute();
}
