/** What the console may know about the Zai connection. No credential, token or key is in it. */
export class ZaiConnectionStatusResponse {
  readonly configured!: boolean;
  readonly authUrl!: string | null;
  readonly coreApiUrl!: string | null;
  readonly platformApiUrl!: string | null;
  /** Whether the webhook signing key is set; never the key. */
  readonly webhookKeySet!: boolean;
}

/** The result of fetching a token from Zai with the configured credentials. */
export class ZaiConnectionCheckResponse {
  readonly ok!: boolean;
  /** Why it failed. Null on success. */
  readonly reason!: string | null;
  readonly checkedAt!: string;
}
