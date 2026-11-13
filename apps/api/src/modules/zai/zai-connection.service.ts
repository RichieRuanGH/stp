import { Inject, Injectable } from '@nestjs/common';
import { ZAI_CHANNEL } from '@stp/shared';
import { ZaiAuthError, ZaiNetworkError } from '@stp/zai-client';
import { APP_CONFIG, webhookSecretsFor, type AppConfig } from '../../config/app-config';
import { ZaiClientSource } from './zai-client-source';

export interface ZaiConnectionStatus {
  readonly configured: boolean;
  /** Where the credentials in use come from. */
  readonly source: 'DATABASE' | 'NONE';
  /** The name and environment of the credential in use, when it is one from the list. */
  readonly credentialName: string | null;
  readonly environment: 'PRODUCTION' | 'PRELIVE' | null;
  /** The hosts calls go to. Addresses only; never a credential. */
  readonly authUrl: string | null;
  readonly coreApiUrl: string | null;
  readonly platformApiUrl: string | null;
  /** Whether a webhook signing key is set, not the key. */
  readonly webhookKeySet: boolean;
  /** Why the credential switched on cannot be used, if that is so. */
  readonly problem: string | null;
}

export interface ZaiConnectionCheck {
  readonly ok: boolean;
  /** Why it failed. Null on success. */
  readonly reason: string | null;
  readonly checkedAt: string;
}

/** The Zai connection in use, for the console: where it comes from, and whether it works. */
@Injectable()
export class ZaiConnectionService {
  constructor(
    private readonly source: ZaiClientSource,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'webhooks'>,
  ) {}

  async status(): Promise<ZaiConnectionStatus> {
    const { client, origin, hosts, problem } = await this.source.current();
    return {
      configured: client !== null,
      source: origin.source,
      credentialName: origin.source === 'DATABASE' ? origin.name : null,
      environment: origin.source === 'DATABASE' ? origin.environment : null,
      authUrl: hosts?.authUrl ?? null,
      coreApiUrl: hosts?.coreApiUrl ?? null,
      platformApiUrl: hosts?.platformApiUrl ?? null,
      webhookKeySet: webhookSecretsFor(this.config.webhooks, ZAI_CHANNEL).length > 0,
      problem,
    };
  }

  /** Asks Zai for a fresh token. Never throws: a refusal is a result the console shows. */
  async check(): Promise<ZaiConnectionCheck> {
    const checkedAt = new Date().toISOString();
    const { client, problem } = await this.source.current();
    if (!client) {
      return {
        ok: false,
        reason:
          problem ?? 'Cannot connect to Zai: no credential is switched on (Zai configuration page)',
        checkedAt,
      };
    }
    try {
      await client.checkCredentials();
      return { ok: true, reason: null, checkedAt };
    } catch (e) {
      // Both messages are written by the client and carry no credential or Zai body.
      const reason =
        e instanceof ZaiAuthError || e instanceof ZaiNetworkError ? e.message : 'unexpected error';
      return { ok: false, reason, checkedAt };
    }
  }
}
