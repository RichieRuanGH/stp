import { Injectable } from '@nestjs/common';
import { createZaiClient, type ZaiClient, type ZaiConfig } from '@stp/zai-client';
import { ZaiCredentialService } from './zai-credential.service';

/** Where the Zai client's credentials came from: the credential switched on in the list, or nowhere. */
export type ZaiClientOrigin =
  | {
      readonly source: 'DATABASE';
      readonly credentialId: string;
      readonly name: string;
      readonly environment: 'PRODUCTION' | 'PRELIVE';
    }
  | { readonly source: 'NONE' };

export interface ZaiClientLookup {
  /** Null when no credential is switched on, or the one that is cannot be opened. */
  readonly client: ZaiClient | null;
  readonly origin: ZaiClientOrigin;
  /** The addresses the client uses; never a credential. */
  readonly hosts: Pick<ZaiConfig, 'authUrl' | 'coreApiUrl' | 'platformApiUrl'> | null;
  /** Why the credential switched on cannot be used, when that is why there is no client. */
  readonly problem: string | null;
}

/**
 * The Zai client the system uses, and which credential it was built from.
 *
 * Only the credential switched on in the console's list is used. With none switched on there is no
 * client and Zai cannot be connected: nothing falls back to the server's environment variables, so
 * what the system talks to Zai as is always what the page shows. Switching on another credential
 * takes effect on the next call: the client is looked up each time, and rebuilt only when the
 * credential in use is not the one it was built from.
 *
 * Anything that wants to call Zai asks this, and never builds a client of its own.
 */
@Injectable()
export class ZaiClientSource {
  private cached: { readonly version: string; readonly client: ZaiClient } | null = null;

  constructor(private readonly credentials: ZaiCredentialService) {}

  async current(): Promise<ZaiClientLookup> {
    const opened = await this.credentials.openEnabled();
    if (!opened.ok) {
      return {
        client: null,
        origin: { source: 'NONE' },
        hosts: null,
        problem: opened.reason === 'UNREADABLE' ? opened.problem : null,
      };
    }
    const { credential } = opened;
    if (this.cached?.version !== credential.version) {
      this.cached = { version: credential.version, client: createZaiClient(credential.config) };
    }
    return {
      client: this.cached.client,
      origin: {
        source: 'DATABASE',
        credentialId: credential.version,
        name: credential.name,
        environment: credential.environment,
      },
      hosts: {
        authUrl: credential.config.authUrl,
        coreApiUrl: credential.config.coreApiUrl,
        platformApiUrl: credential.config.platformApiUrl,
      },
      problem: null,
    };
  }
}
