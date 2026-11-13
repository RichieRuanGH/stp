/**
 * One Zai credential as the console sees it. The three credentials are never here, not even
 * masked: they are stored, and that is all the console is told.
 */
export class ZaiCredentialResponse {
  readonly credentialId!: string;
  readonly name!: string;
  readonly environment!: 'PRODUCTION' | 'PRELIVE';
  readonly tokenUrl!: string;
  readonly coreApiUrl!: string;
  readonly platformApiUrl!: string;
  /** True for the one the system uses. At most one credential is. */
  readonly enabled!: boolean;
  /** When it was last switched on. */
  readonly enabledAt!: string | null;
  readonly enabledBy!: string | null;
  readonly createdAt!: string;
  readonly createdBy!: string | null;
}

/** Where the Zai calls get their credentials from right now. */
export class ZaiInUseResponse {
  /**
   * `DATABASE`: the enabled credential in the list. `NONE`: no credential is enabled (or the
   * enabled one cannot be opened), so Zai cannot be connected. Nothing falls back to the server's
   * environment variables.
   */
  readonly source!: 'DATABASE' | 'NONE';
  readonly credentialId!: string | null;
  readonly name!: string | null;
  readonly environment!: 'PRODUCTION' | 'PRELIVE' | null;
  /** Why the enabled credential cannot be used (its secrets cannot be opened), if that is so. */
  readonly problem!: string | null;
}

export class ZaiCredentialListResponse {
  readonly credentials!: ZaiCredentialResponse[];
  readonly inUse!: ZaiInUseResponse;
  /** Whether the server has the key it needs to seal secrets. Without it nothing can be added. */
  readonly secretKeyConfigured!: boolean;
}

/** One of the two checks a connection test makes. */
export class ZaiCheckStepResponse {
  readonly ok!: boolean;
  /** False when the step was skipped (the Zai service could not be reached, so there was no point). */
  readonly ran!: boolean;
  /** Why it failed. Null when it passed. */
  readonly reason!: string | null;
}

export class ZaiCredentialCheckResponse {
  /** True only when both checks passed. */
  readonly ok!: boolean;
  /** Why it failed (the failing checks, in one line). Null on success. */
  readonly reason!: string | null;
  readonly checkedAt!: string;
  /** Zai's health check, `GET /status` on the authentication host. Needs no credential. */
  readonly service!: ZaiCheckStepResponse;
  /** A token request with this credential: proves the client id, secret and scope. */
  readonly credentials!: ZaiCheckStepResponse;
}
