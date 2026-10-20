import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { isValidTotpSeed } from '@stp/rooroo-ex-client';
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
import type { UpdateRooRooConnectionDto } from './rooroo-connection.dto';
import {
  findConnection,
  saveConnection,
  type RooRooConnectionRow,
} from './rooroo-connection.repository';
import type { RooRooConnectionResponse } from './rooroo-connection.response';

const OBJECT_TABLE = 'stp.rooroo_connection';

/** A connection with its secrets opened, for the one caller that signs in to Integral. */
export interface OpenConnection {
  /**
   * Changes when the CREDENTIALS do (address, organisation, user, and when each secret was last
   * changed) and on nothing else, so switching the connection on or off keeps the session that
   * was signed in. Keys the client and the stored session token built from them.
   */
  readonly version: string;
  readonly baseUrl: string;
  readonly loginOrg: string;
  readonly username: string;
  readonly password: string;
  readonly totpSecret: string;
}

export type ConnectionLookup =
  | { readonly ok: true; readonly connection: OpenConnection }
  | { readonly ok: false; readonly reason: string };

/**
 * The RooRooEx connection: what is shown on the console page, what is saved from it, and what the
 * Integral client is built from.
 *
 * The two secrets are sealed on the way in and opened only in `open()`. Nothing returned to a
 * caller of `view()` or `save()` contains either, and neither reaches an audit event or a log.
 */
@Injectable()
export class RooRooConnectionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  /** The connection as the page shows it: no secret, only whether each is set and since when. */
  async view(): Promise<RooRooConnectionResponse> {
    return this.toView(await findConnection(this.db));
  }

  /**
   * Saves the connection. A secret left out keeps the stored one; the first save needs both.
   * One transaction with its audit events: the row's own deferred trigger refuses a change that
   * has none.
   */
  async save(
    input: UpdateRooRooConnectionDto,
    actor: AuditActor,
  ): Promise<RooRooConnectionResponse> {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    const actorId = actor.userId;
    const key = this.key();

    if (input.totpSecret !== undefined && !isValidTotpSeed(input.totpSecret)) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        'totpSecret is not an authenticator seed: it must be base32 (letters A–Z and digits 2–7, at least 16 characters).',
      );
    }

    try {
      await withTx(this.db, async (tx) => {
        const before = await findConnection(tx, { forUpdate: true });
        if (!before && (input.password === undefined || input.totpSecret === undefined)) {
          throw new ApiError(
            400,
            'VALIDATION_FAILED',
            'The first save needs the password and the authenticator seed.',
          );
        }

        const now = new Date();
        const passwordChanged = input.password !== undefined;
        const seedChanged = input.totpSecret !== undefined;
        await saveConnection(tx, {
          baseUrl: input.baseUrl,
          loginOrg: input.loginOrg,
          username: input.username,
          passwordEnc: passwordChanged
            ? encryptSecret(input.password as string, key)
            : (before as RooRooConnectionRow).password_enc,
          totpSecretEnc: seedChanged
            ? encryptSecret(input.totpSecret as string, key)
            : (before as RooRooConnectionRow).totp_secret_enc,
          passwordChangedAt: passwordChanged
            ? now
            : (before as RooRooConnectionRow).password_changed_at,
          totpChangedAt: seedChanged ? now : (before as RooRooConnectionRow).totp_changed_at,
          enabled: input.enabled,
          actorId,
        });
        const after = (await findConnection(tx)) as RooRooConnectionRow;

        await this.audit.record(tx, {
          actor,
          eventType: before ? 'RECORD_UPDATED' : 'RECORD_CREATED',
          objectTable: OBJECT_TABLE,
          objectId: '1',
          ...(before ? { before: safe(before) } : {}),
          after: safe(after),
        });
        if (passwordChanged || seedChanged) {
          await this.audit.record(tx, {
            actor,
            eventType: 'SECRET_ROTATED',
            objectTable: OBJECT_TABLE,
            objectId: '1',
            detail: {
              changed: [
                ...(passwordChanged ? ['password'] : []),
                ...(seedChanged ? ['authenticatorSeed'] : []),
              ],
            },
          });
        }
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw mapDbError(e) ?? e;
    }
    return this.view();
  }

  /**
   * The connection with its secrets opened, or why there is none to use. For the Integral client
   * only. The reason is for an operator and names no secret.
   */
  async open(options: { requireEnabled?: boolean } = {}): Promise<ConnectionLookup> {
    const requireEnabled = options.requireEnabled ?? true;
    const row = await findConnection(this.db);
    if (!row) {
      return {
        ok: false,
        reason: 'the RooRooEx connection has not been set up (Administration → RooRooEx)',
      };
    }
    if (requireEnabled && !row.enabled) {
      return {
        ok: false,
        reason: 'the RooRooEx connection is switched off (Administration → RooRooEx)',
      };
    }
    try {
      const key = parseSecretKey(this.config.roorooEx.secretBoxKey);
      return {
        ok: true,
        connection: {
          version: credentialsVersion(row),
          baseUrl: row.base_url,
          loginOrg: row.login_org,
          username: row.username,
          password: decryptSecret(row.password_enc, key),
          totpSecret: decryptSecret(row.totp_secret_enc, key),
        },
      };
    } catch (e) {
      const why = e instanceof SecretBoxError ? e.message : 'unreadable';
      return {
        ok: false,
        reason: `the stored RooRooEx credentials cannot be opened (${why}); enter them again on the RooRooEx page`,
      };
    }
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

  private toView(row: RooRooConnectionRow | null): RooRooConnectionResponse {
    const base = {
      mode: this.config.roorooEx.mode,
      secretKeyConfigured: this.keyUsable(),
    };
    if (!row) {
      return {
        configured: false,
        baseUrl: null,
        loginOrg: null,
        username: null,
        passwordSet: false,
        passwordChangedAt: null,
        totpSecretSet: false,
        totpSecretChangedAt: null,
        enabled: false,
        updatedAt: null,
        updatedBy: null,
        ...base,
      };
    }
    return {
      configured: true,
      baseUrl: row.base_url,
      loginOrg: row.login_org,
      username: row.username,
      passwordSet: true,
      passwordChangedAt: row.password_changed_at.toISOString(),
      totpSecretSet: true,
      totpSecretChangedAt: row.totp_changed_at.toISOString(),
      enabled: row.enabled,
      updatedAt: row.updated_at.toISOString(),
      updatedBy: row.updated_by_name,
      ...base,
    };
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

/** A fingerprint of everything a session token depends on. Holds no secret. */
function credentialsVersion(row: RooRooConnectionRow): string {
  return createHash('sha256')
    .update(
      [
        row.base_url,
        row.login_org,
        row.username,
        row.password_changed_at.toISOString(),
        row.totp_changed_at.toISOString(),
      ].join('\n'),
    )
    .digest('hex');
}

/** What goes to the audit log: every field but the two sealed secrets, which only appear as set. */
function safe(row: RooRooConnectionRow) {
  return {
    baseUrl: row.base_url,
    loginOrg: row.login_org,
    username: row.username,
    enabled: row.enabled,
    passwordSet: true,
    passwordChangedAt: row.password_changed_at.toISOString(),
    totpSecretSet: true,
    totpSecretChangedAt: row.totp_changed_at.toISOString(),
  };
}
