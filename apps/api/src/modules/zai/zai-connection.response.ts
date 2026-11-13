/** What the console may know about the Zai connection. No credential, token or key is in it. */
export class ZaiConnectionStatusResponse {
  readonly configured!: boolean;
  /**
   * Where the credentials in use come from: `DATABASE` (the one switched on in the list) or `NONE`
   * (none is switched on, so Zai cannot be connected). Never the server's environment.
   */
  readonly source!: 'DATABASE' | 'NONE';
  /** The name of the credential in use, when it is one from the list. */
  readonly credentialName!: string | null;
  readonly environment!: 'PRODUCTION' | 'PRELIVE' | null;
  readonly authUrl!: string | null;
  readonly coreApiUrl!: string | null;
  readonly platformApiUrl!: string | null;
  /** Whether the webhook signing key is set; never the key. */
  readonly webhookKeySet!: boolean;
  /** Why the credential switched on cannot be used (its secrets cannot be opened), if so. */
  readonly problem!: string | null;
}

/** The result of fetching a token from Zai with the configured credentials. */
export class ZaiConnectionCheckResponse {
  readonly ok!: boolean;
  /** Why it failed. Null on success. */
  readonly reason!: string | null;
  readonly checkedAt!: string;
}
