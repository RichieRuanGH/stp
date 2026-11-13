import { api } from './http';

/**
 * The Zai credentials, as the API reports them.
 *
 * There is no client id, client secret or scope in any of these types, on purpose: the API never
 * returns them, not even masked. They are typed in once, when a credential is added, and stored.
 */
export type ZaiEnvironment = 'PRODUCTION' | 'PRELIVE';

export type ZaiCredential = {
  readonly credentialId: string;
  readonly name: string;
  /** A label the operator chose. It does not decide any address. */
  readonly environment: ZaiEnvironment;
  readonly tokenUrl: string;
  readonly coreApiUrl: string;
  readonly platformApiUrl: string;
  /** True for the one the system uses; at most one credential is. */
  readonly enabled: boolean;
  readonly enabledAt: string | null;
  readonly enabledBy: string | null;
  readonly createdAt: string;
  readonly createdBy: string | null;
};

/** Where Zai calls get their credentials right now. */
export type ZaiInUse = {
  /** The enabled credential, or `NONE`: Zai cannot be connected. Never the server's environment. */
  readonly source: 'DATABASE' | 'NONE';
  readonly credentialId: string | null;
  readonly name: string | null;
  readonly environment: ZaiEnvironment | null;
  /** Why the enabled credential cannot be used (its secrets cannot be opened), if that is so. */
  readonly problem: string | null;
};

export type ZaiCredentialList = {
  readonly credentials: readonly ZaiCredential[];
  readonly inUse: ZaiInUse;
  /** Whether the server can seal secrets at all. Without it nothing can be added. */
  readonly secretKeyConfigured: boolean;
};

export type AddZaiCredential = {
  readonly name: string;
  readonly environment: ZaiEnvironment;
  readonly tokenUrl: string;
  readonly coreApiUrl: string;
  readonly platformApiUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope: string;
  /** Switch it on straight away, replacing the one in use. */
  readonly enable: boolean;
};

/** One of the two checks of a connection test. */
export type ZaiCheckStep = {
  readonly ok: boolean;
  /** False when it was skipped because the Zai service could not be reached. */
  readonly ran: boolean;
  readonly reason: string | null;
};

/**
 * What a connection test found: Zai's health check (`/status` on the token host) and a token
 * request with the credential. It never contains the token.
 */
export type ZaiCredentialCheck = {
  /** True only when both checks passed. */
  readonly ok: boolean;
  readonly reason: string | null;
  readonly checkedAt: string;
  readonly service: ZaiCheckStep;
  readonly credentials: ZaiCheckStep;
};

const BASE = '/api/v1/zai';

export function listZaiCredentials(): Promise<ZaiCredentialList> {
  return api.get<ZaiCredentialList>(`${BASE}/credentials`);
}

/** Adds a credential to the list. Nothing is replaced. */
export function addZaiCredential(input: AddZaiCredential): Promise<ZaiCredential> {
  return api.post<ZaiCredential>(`${BASE}/credentials`, input);
}

/** Makes this the one credential in use; the one that was in use is switched off. */
export function enableZaiCredential(id: string): Promise<ZaiCredentialList> {
  return api.post<ZaiCredentialList>(`${BASE}/credentials/${id}/enable`);
}

/**
 * Deletes a credential for good. A stored credential cannot be edited, so this is how a wrong one is
 * corrected: delete it, then add it again. Answers with the list without it.
 */
export function deleteZaiCredential(id: string): Promise<ZaiCredentialList> {
  return api.delete<ZaiCredentialList>(`${BASE}/credentials/${id}`);
}

/** Tests the connection to Zai with this credential: `/status`, then a token. Moves nothing. */
export function testZaiCredential(id: string): Promise<ZaiCredentialCheck> {
  return api.post<ZaiCredentialCheck>(`${BASE}/credentials/${id}/test`);
}
