import { api } from './http';

/**
 * The RooRooEx (Integral) connection, as the API reports it.
 *
 * There is no password and no authenticator seed in this type, on purpose: the API never returns
 * either, not even masked. All it says is whether each is set, and when it last changed.
 */
export type RooRooConnection = {
  readonly configured: boolean;
  readonly baseUrl: string | null;
  readonly loginOrg: string | null;
  readonly username: string | null;
  readonly passwordSet: boolean;
  readonly passwordChangedAt: string | null;
  readonly totpSecretSet: boolean;
  readonly totpSecretChangedAt: string | null;
  readonly enabled: boolean;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
  /** `mock` never reaches Integral, whatever is saved. */
  readonly mode: 'mock' | 'http';
  /** Whether the server can seal secrets at all. */
  readonly secretKeyConfigured: boolean;
};

/**
 * What a save sends. `password` and `totpSecret` are present ONLY when the operator typed a new
 * one: leaving a key out is how "keep the stored value" is said.
 */
export type SaveRooRooConnection = {
  readonly baseUrl: string;
  readonly loginOrg: string;
  readonly username: string;
  readonly enabled: boolean;
  readonly password?: string;
  readonly totpSecret?: string;
};

/**
 * What signing in to Integral with the saved connection found. It never contains the session
 * token, the password or a code: only whether it worked, when the new session expires, and, if
 * it did not, Integral's own words for why.
 */
export type RooRooLoginCheck = {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly expiresAt: string | null;
  readonly checkedAt: string;
};

export function getRooRooConnection(): Promise<RooRooConnection> {
  return api.get<RooRooConnection>('/api/v1/rooroo-ex/connection');
}

/** Signs in to Integral for real with what is SAVED. Moves no money; spends one one-time code. */
export function testRooRooLogin(): Promise<RooRooLoginCheck> {
  return api.post<RooRooLoginCheck>('/api/v1/rooroo-ex/connection/test-login');
}

export function saveRooRooConnection(input: SaveRooRooConnection): Promise<RooRooConnection> {
  return api.put<RooRooConnection>('/api/v1/rooroo-ex/connection', input);
}
