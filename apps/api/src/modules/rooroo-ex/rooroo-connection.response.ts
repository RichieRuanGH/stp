/**
 * The RooRooEx connection as the console sees it.
 *
 * The two secrets are never here, not even masked: only whether each is set and when it last
 * changed. What can be read back is exactly what is not secret.
 */
export class RooRooConnectionResponse {
  /** False until the connection has been saved once. */
  readonly configured!: boolean;
  readonly baseUrl!: string | null;
  readonly loginOrg!: string | null;
  readonly username!: string | null;
  readonly passwordSet!: boolean;
  readonly passwordChangedAt!: string | null;
  readonly totpSecretSet!: boolean;
  readonly totpSecretChangedAt!: string | null;
  readonly enabled!: boolean;
  readonly updatedAt!: string | null;
  /** The display name of whoever saved it last. */
  readonly updatedBy!: string | null;
  /**
   * How this server is running: `mock` never reaches Integral whatever is saved here; `http`
   * uses the saved connection.
   */
  readonly mode!: 'mock' | 'http';
  /** Whether the server has the key it needs to seal secrets. Without it nothing can be saved. */
  readonly secretKeyConfigured!: boolean;
}
