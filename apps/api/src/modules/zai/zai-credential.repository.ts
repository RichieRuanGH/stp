import type { Queryable, Tx } from '../../common/db/db';

export type ZaiEnvironment = 'PRODUCTION' | 'PRELIVE';

export interface ZaiCredentialRow {
  readonly credential_id: string;
  readonly name: string;
  readonly environment: ZaiEnvironment;
  readonly token_url: string;
  readonly core_api_url: string;
  readonly platform_api_url: string;
  /** Sealed (`v1:…`). Read only by the code that talks to Zai. */
  readonly client_id_enc: string;
  /** Sealed (`v1:…`). */
  readonly client_secret_enc: string;
  /** Sealed (`v1:…`). */
  readonly scope_enc: string;
  readonly enabled: boolean;
  readonly enabled_at: Date | null;
  readonly enabled_by_name: string | null;
  readonly created_at: Date;
  readonly created_by_name: string | null;
}

function select(q: Queryable) {
  return q
    .selectFrom('stp.zai_credential as c')
    .leftJoin('iam.user_account as cu', 'cu.user_id', 'c.created_by')
    .leftJoin('iam.user_account as eu', 'eu.user_id', 'c.enabled_by')
    .select([
      'c.credential_id',
      'c.name',
      'c.environment',
      'c.token_url',
      'c.core_api_url',
      'c.platform_api_url',
      'c.client_id_enc',
      'c.client_secret_enc',
      'c.scope_enc',
      'c.enabled',
      'c.enabled_at',
      'eu.display_name as enabled_by_name',
      'c.created_at',
      'cu.display_name as created_by_name',
    ]);
}

/** Every credential: the one in use first, then newest first. */
export async function listCredentials(q: Queryable): Promise<readonly ZaiCredentialRow[]> {
  const rows = await select(q)
    .orderBy('c.enabled', 'desc')
    .orderBy('c.created_at', 'desc')
    .execute();
  return rows as ZaiCredentialRow[];
}

/** One credential. `forUpdate` locks its row for the caller's transaction. */
export async function findCredential(
  q: Queryable,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<ZaiCredentialRow | null> {
  let query = select(q).where('c.credential_id', '=', id);
  // Only the credential's own row: a bare FOR UPDATE would also lock the user rows on the nullable
  // side of the joins, which PostgreSQL refuses.
  if (options.forUpdate) query = query.forUpdate('c');
  const row = await query.executeTakeFirst();
  return (row as ZaiCredentialRow | undefined) ?? null;
}

/** The credential in use, or null when none is switched on. */
export async function findEnabled(q: Queryable): Promise<ZaiCredentialRow | null> {
  const row = await select(q).where('c.enabled', '=', true).executeTakeFirst();
  return (row as ZaiCredentialRow | undefined) ?? null;
}

export interface CredentialInsert {
  readonly credentialId: string;
  readonly name: string;
  readonly environment: ZaiEnvironment;
  readonly tokenUrl: string;
  readonly coreApiUrl: string;
  readonly platformApiUrl: string;
  readonly clientIdEnc: string;
  readonly clientSecretEnc: string;
  readonly scopeEnc: string;
  readonly actorId: string;
}

/** Stores a new credential, switched off. */
export async function insertCredential(tx: Tx, w: CredentialInsert): Promise<void> {
  await tx
    .insertInto('stp.zai_credential')
    .values({
      credential_id: w.credentialId,
      name: w.name,
      environment: w.environment,
      token_url: w.tokenUrl,
      core_api_url: w.coreApiUrl,
      platform_api_url: w.platformApiUrl,
      client_id_enc: w.clientIdEnc,
      client_secret_enc: w.clientSecretEnc,
      scope_enc: w.scopeEnc,
      enabled: false,
      created_by: w.actorId,
    })
    .execute();
}

/**
 * Locks every credential for this transaction, so two people switching at once take turns. The
 * unique index would refuse the second anyway; this makes it wait and then see the first.
 */
export async function lockAllCredentials(tx: Tx): Promise<void> {
  await tx.selectFrom('stp.zai_credential').select('credential_id').forUpdate().execute();
}

/**
 * Makes `id` the one in use: every other credential is switched off first, then this one on, in
 * the caller's transaction. Returns the one it replaced, if any.
 */
export async function switchOn(
  tx: Tx,
  id: string,
  actorId: string,
): Promise<{ readonly id: string; readonly name: string } | null> {
  const previous = await tx
    .selectFrom('stp.zai_credential')
    .select(['credential_id', 'name'])
    .where('enabled', '=', true)
    .where('credential_id', '<>', id)
    .executeTakeFirst();
  if (previous) {
    await tx
      .updateTable('stp.zai_credential')
      .set({ enabled: false })
      .where('credential_id', '=', previous.credential_id)
      .execute();
  }
  await tx
    .updateTable('stp.zai_credential')
    .set({ enabled: true, enabled_at: new Date(), enabled_by: actorId })
    .where('credential_id', '=', id)
    .execute();
  return previous ? { id: previous.credential_id, name: previous.name } : null;
}

/** Removes one credential. The caller has locked it. */
export async function deleteCredential(tx: Tx, id: string): Promise<void> {
  await tx.deleteFrom('stp.zai_credential').where('credential_id', '=', id).execute();
}
