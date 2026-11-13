import { Inject, Injectable } from '@nestjs/common';
import {
  checkZaiStatus,
  createZaiClient,
  ZaiApiError,
  ZaiAuthError,
  ZaiNetworkError,
  type ZaiConfig,
} from '@stp/zai-client';
import { uuidv7 } from 'uuidv7';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import {
  decryptSecret,
  encryptSecret,
  parseSecretKey,
  SecretBoxError,
} from '../../common/crypto/secret-box';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import type { AddZaiCredentialDto } from './zai-credential.dto';
import {
  findCredential,
  findEnabled,
  deleteCredential,
  insertCredential,
  listCredentials,
  lockAllCredentials,
  switchOn,
  type ZaiCredentialRow,
} from './zai-credential.repository';
import type {
  ZaiCheckStepResponse,
  ZaiCredentialCheckResponse,
  ZaiCredentialListResponse,
  ZaiCredentialResponse,
  ZaiInUseResponse,
} from './zai-credential.response';

const OBJECT_TABLE = 'stp.zai_credential';

/** A credential with its secrets opened, for the one caller that talks to Zai. */
export interface OpenZaiCredential {
  /** Identifies the credential. A stored credential never changes, so this is enough to cache by. */
  readonly version: string;
  readonly name: string;
  readonly environment: 'PRODUCTION' | 'PRELIVE';
  readonly config: ZaiConfig;
}

export type OpenLookup =
  | { readonly ok: true; readonly credential: OpenZaiCredential }
  /** No credential is switched on. */
  | { readonly ok: false; readonly reason: 'NONE' }
  /** One is switched on, but its secrets cannot be opened (the key is missing or has changed). */
  | { readonly ok: false; readonly reason: 'UNREADABLE'; readonly problem: string };

/**
 * The Zai credentials: the list the console shows, what is added to it, which one is in use, and
 * the one open credential the Zai client is built from.
 *
 * The three credentials are sealed on the way in and opened only in `open()`. Nothing returned by
 * `list()`, `add()` or `enable()` contains any of them, and none reaches an audit event or a log.
 * A credential is never changed: adding is how a correction is made, and switching one on is the
 * only thing that moves.
 */
@Injectable()
export class ZaiCredentialService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ZaiCredentialListResponse> {
    const rows = await listCredentials(this.db);
    return {
      credentials: rows.map(toView),
      inUse: await this.inUse(),
      secretKeyConfigured: this.keyUsable(),
    };
  }

  /**
   * Adds a credential to the list, switched off unless `enable` asks otherwise, and then it replaces
   * the one in use. One transaction with its audit events (the table's deferred trigger refuses a
   * change that has none).
   */
  async add(input: AddZaiCredentialDto, actor: AuditActor): Promise<ZaiCredentialResponse> {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    const actorId = actor.userId;
    const key = this.key();
    const credentialId = uuidv7();

    try {
      await withTx(this.db, async (tx) => {
        await insertCredential(tx, {
          credentialId,
          name: input.name,
          environment: input.environment,
          tokenUrl: input.tokenUrl,
          coreApiUrl: input.coreApiUrl,
          platformApiUrl: input.platformApiUrl,
          clientIdEnc: encryptSecret(input.clientId, key),
          clientSecretEnc: encryptSecret(input.clientSecret, key),
          scopeEnc: encryptSecret(input.scope, key),
          actorId,
        });
        const added = (await findCredential(tx, credentialId)) as ZaiCredentialRow;
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_CREATED',
          objectTable: OBJECT_TABLE,
          objectId: credentialId,
          after: safe(added),
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'SECRET_ROTATED',
          objectTable: OBJECT_TABLE,
          objectId: credentialId,
          detail: { changed: ['clientId', 'clientSecret', 'scope'] },
        });
        if (input.enable) await this.switchOnAudited(tx, credentialId, added, actor);
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return toView((await findCredential(this.db, credentialId)) as ZaiCredentialRow);
  }

  /**
   * Makes this credential the one in use; the one that was in use is switched off in the same
   * transaction, so there is never a moment with two or, by this route, none. Switching on the one
   * already in use changes nothing.
   */
  async enable(id: string, actor: AuditActor): Promise<ZaiCredentialListResponse> {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    try {
      await withTx(this.db, async (tx) => {
        await lockAllCredentials(tx);
        const row = await findCredential(tx, id);
        if (!row) throw notFound();
        if (row.enabled) return;
        await this.switchOnAudited(tx, id, row, actor);
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return this.list();
  }

  /**
   * Deletes a credential. This is how a wrong one is corrected: a stored credential cannot be
   * edited, so it is deleted and added again. It may be the one in use, and then the system has no
   * credential and Zai cannot be connected until another is switched on. Audited
   * (`RECORD_DELETED`, with what was deleted but never a secret) in the same transaction.
   */
  async remove(id: string, actor: AuditActor): Promise<ZaiCredentialListResponse> {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    try {
      await withTx(this.db, async (tx) => {
        const row = await findCredential(tx, id, { forUpdate: true });
        if (!row) throw notFound();
        await deleteCredential(tx, id);
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_DELETED',
          objectTable: OBJECT_TABLE,
          objectId: id,
          before: safe(row),
          detail: { wasInUse: row.enabled },
        });
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return this.list();
  }

  /**
   * Tests the connection to Zai with this credential, whether or not it is the one in use. Two
   * checks, each reported on its own:
   *   - the service: Zai's health check, `GET /status` on the authentication host (no credential);
   *   - the credentials: a token request, which proves the client id, secret and scope.
   * If the service cannot be reached at all the token request is skipped, since it cannot succeed.
   *
   * Moves nothing and never returns a token. Always an answer: a failure is `ok: false` with a reason
   * that names no credential. Audited as `ZAI_CALLED`.
   */
  async test(id: string, actor: AuditActor): Promise<ZaiCredentialCheckResponse> {
    const row = await findCredential(this.db, id);
    if (!row) throw notFound();
    const checkedAt = new Date().toISOString();

    const service = await runStep(() => checkZaiStatus(row.token_url));
    const credentials: Step = service.unreachable
      ? {
          ok: false,
          ran: false,
          reason: 'not checked: the Zai service could not be reached',
          unreachable: false,
        }
      : await runStep(async () => {
          await createZaiClient(this.openRow(row).config).checkCredentials();
        });

    const ok = service.ok && credentials.ok;
    const reason = ok
      ? null
      : [
          service.ok ? null : `Zai service (/status): ${service.reason}`,
          credentials.ok ? null : `Credentials: ${credentials.reason}`,
        ]
          .filter((r) => r !== null)
          .join('; ');

    await withTx(this.db, (tx) =>
      this.audit.record(tx, {
        actor,
        eventType: 'ZAI_CALLED',
        outcome: ok ? 'SUCCESS' : 'FAILED',
        objectTable: OBJECT_TABLE,
        objectId: id,
        detail: {
          call: 'status and token',
          purpose: 'connection check',
          name: row.name,
          environment: row.environment,
          ok,
          service: { ok: service.ok, ...(service.ok ? {} : { reason: service.reason }) },
          credentials: {
            ok: credentials.ok,
            ran: credentials.ran,
            ...(credentials.ok ? {} : { reason: credentials.reason }),
          },
        },
      }),
    );
    return {
      ok,
      reason,
      checkedAt,
      service: publicStep(service),
      credentials: publicStep(credentials),
    };
  }

  /** The credential in use, opened. For the Zai client only. */
  async openEnabled(): Promise<OpenLookup> {
    const row = await findEnabled(this.db);
    if (!row) return { ok: false, reason: 'NONE' };
    try {
      return { ok: true, credential: this.openRow(row) };
    } catch (e) {
      const why = e instanceof SecretBoxError ? e.message : 'unreadable';
      return {
        ok: false,
        reason: 'UNREADABLE',
        problem: `the stored Zai credentials cannot be opened (${why}); add them again on the Zai configuration page`,
      };
    }
  }

  /** Where Zai calls get their credentials from right now. */
  async inUse(): Promise<ZaiInUseResponse> {
    const opened = await this.openEnabled();
    if (opened.ok) {
      return {
        source: 'DATABASE',
        credentialId: opened.credential.version,
        name: opened.credential.name,
        environment: opened.credential.environment,
        problem: null,
      };
    }
    if (opened.reason === 'UNREADABLE') {
      const row = await findEnabled(this.db);
      return {
        source: 'NONE',
        credentialId: row?.credential_id ?? null,
        name: row?.name ?? null,
        environment: row?.environment ?? null,
        problem: opened.problem,
      };
    }
    return { source: 'NONE', credentialId: null, name: null, environment: null, problem: null };
  }

  private async switchOnAudited(
    tx: Parameters<typeof switchOn>[0],
    id: string,
    row: ZaiCredentialRow,
    actor: AuditActor,
  ): Promise<void> {
    const replaced = await switchOn(tx, id, actor.userId as string);
    await this.audit.record(tx, {
      actor,
      eventType: 'ZAI_CREDENTIAL_ENABLED',
      objectTable: OBJECT_TABLE,
      objectId: id,
      detail: {
        name: row.name,
        environment: row.environment,
        replaced: replaced ? { credentialId: replaced.id, name: replaced.name } : null,
      },
    });
  }

  private openRow(row: ZaiCredentialRow): OpenZaiCredential {
    const key = parseSecretKey(this.config.roorooEx.secretBoxKey);
    return {
      version: row.credential_id,
      name: row.name,
      environment: row.environment,
      config: {
        clientId: decryptSecret(row.client_id_enc, key),
        clientSecret: decryptSecret(row.client_secret_enc, key),
        scope: decryptSecret(row.scope_enc, key),
        authUrl: row.token_url,
        coreApiUrl: row.core_api_url,
        platformApiUrl: row.platform_api_url,
      },
    };
  }

  private key(): Buffer {
    try {
      return parseSecretKey(this.config.roorooEx.secretBoxKey);
    } catch {
      throw new ApiError(
        503,
        'SECRET_KEY_NOT_CONFIGURED',
        'The server has no SECRET_BOX_KEY, so secrets cannot be stored. Set one (pnpm secret:key) and restart.',
      );
    }
  }

  private keyUsable(): boolean {
    try {
      parseSecretKey(this.config.roorooEx.secretBoxKey);
      return true;
    } catch {
      return false;
    }
  }
}

/** What one check found. `unreachable`: nothing answered at all. */
interface Step extends ZaiCheckStepResponse {
  readonly unreachable: boolean;
}

const publicStep = ({ ok, ran, reason }: Step): ZaiCheckStepResponse => ({ ok, ran, reason });

/**
 * Runs one check and turns what it throws into words. Every message here is written by this code or
 * by the Zai client, and carries no credential, token or request body.
 */
async function runStep(check: () => Promise<void>): Promise<Step> {
  try {
    await check();
    return { ok: true, ran: true, reason: null, unreachable: false };
  } catch (e) {
    const reason =
      e instanceof ZaiAuthError || e instanceof ZaiNetworkError || e instanceof ZaiApiError
        ? e.message
        : e instanceof SecretBoxError
          ? `the stored credentials cannot be opened (${e.message}); add them again`
          : 'unexpected error';
    return { ok: false, ran: true, reason, unreachable: e instanceof ZaiNetworkError };
  }
}

const notFound = () => new ApiError(404, 'ZAI_CREDENTIAL_NOT_FOUND', 'No such Zai credential.');

function toView(row: ZaiCredentialRow): ZaiCredentialResponse {
  return {
    credentialId: row.credential_id,
    name: row.name,
    environment: row.environment,
    tokenUrl: row.token_url,
    coreApiUrl: row.core_api_url,
    platformApiUrl: row.platform_api_url,
    enabled: row.enabled,
    enabledAt: row.enabled_at?.toISOString() ?? null,
    enabledBy: row.enabled_by_name,
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by_name,
  };
}

/** What goes to the audit log: everything but the sealed credentials, which only appear as set. */
function safe(row: ZaiCredentialRow) {
  return {
    name: row.name,
    environment: row.environment,
    tokenUrl: row.token_url,
    coreApiUrl: row.core_api_url,
    platformApiUrl: row.platform_api_url,
    enabled: row.enabled,
    credentialsSet: true,
  };
}
