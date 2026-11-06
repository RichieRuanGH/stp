import { Inject, Injectable } from '@nestjs/common';
import { ZAI_CHANNEL } from '@stp/shared';
import { ZaiAuthError, ZaiNetworkError, type ZaiClient } from '@stp/zai-client';
import { APP_CONFIG, webhookSecretsFor, type AppConfig } from '../../config/app-config';
import { ZAI_CLIENT } from './zai.token';

export interface ZaiConnectionStatus {
  readonly configured: boolean;
  /** The hosts calls go to. Addresses only; never a credential. */
  readonly authUrl: string | null;
  readonly coreApiUrl: string | null;
  readonly platformApiUrl: string | null;
  /** Whether a webhook signing key is set, not the key. */
  readonly webhookKeySet: boolean;
}

export interface ZaiConnectionCheck {
  readonly ok: boolean;
  /** Why it failed. Null on success. */
  readonly reason: string | null;
  readonly checkedAt: string;
}

@Injectable()
export class ZaiConnectionService {
  constructor(
    @Inject(ZAI_CLIENT) private readonly client: ZaiClient | null,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'zai' | 'webhooks'>,
  ) {}

  status(): ZaiConnectionStatus {
    const zai = this.config.zai;
    return {
      configured: zai !== null,
      authUrl: zai?.authUrl ?? null,
      coreApiUrl: zai?.coreApiUrl ?? null,
      platformApiUrl: zai?.platformApiUrl ?? null,
      webhookKeySet: webhookSecretsFor(this.config.webhooks, ZAI_CHANNEL).length > 0,
    };
  }

  /** Asks Zai for a fresh token. Never throws: a refusal is a result the console shows. */
  async check(): Promise<ZaiConnectionCheck> {
    const checkedAt = new Date().toISOString();
    if (!this.client) {
      return { ok: false, reason: 'Zai credentials are not configured (ZAI_CLIENT_*)', checkedAt };
    }
    try {
      await this.client.checkCredentials();
      return { ok: true, reason: null, checkedAt };
    } catch (e) {
      // Both messages are written by the client and carry no credential or Zai body.
      const reason =
        e instanceof ZaiAuthError || e instanceof ZaiNetworkError ? e.message : 'unexpected error';
      return { ok: false, reason, checkedAt };
    }
  }
}
