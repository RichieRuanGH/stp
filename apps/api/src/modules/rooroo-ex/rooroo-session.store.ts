import { Inject, Injectable } from '@nestjs/common';
import type { TokenStore } from '@stp/rooroo-ex-client';
import { decryptSecret, encryptSecret, parseSecretKey } from '../../common/crypto/secret-box';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/**
 * Keeps the Integral session token in `stp.rooroo_session`, sealed.
 *
 * The token is a credential: whoever holds it is signed in as the broker user for hours. It is
 * encrypted with `SECRET_BOX_KEY` before it reaches the database, never logged, and never part of
 * an answer. A token is only ever read back for the same connection version it was obtained with,
 * so changing the account, the password or the authenticator seed discards it.
 *
 * Everything here fails soft: a token that cannot be read, opened or written costs one more
 * sign-in, and must never stop a credit that could otherwise be sent.
 */
@Injectable()
export class RooRooSessionStore {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The store for the token obtained with the credentials named by `version`. */
  forConnection(version: string): TokenStore {
    return {
      load: async () => {
        try {
          const key = parseSecretKey(this.config.roorooEx.secretBoxKey);
          const row = await this.db
            .selectFrom('stp.rooroo_session')
            .select(['token_enc', 'expires_at'])
            .where('connection_id', '=', 1)
            .where('connection_version', '=', version)
            .executeTakeFirst();
          if (!row || row.expires_at.getTime() <= Date.now()) return null;
          return { value: decryptSecret(row.token_enc, key), expiresAt: row.expires_at.getTime() };
        } catch {
          return null;
        }
      },
      save: async (value, expiresAt) => {
        if (expiresAt <= Date.now()) return;
        const key = parseSecretKey(this.config.roorooEx.secretBoxKey);
        const values = {
          connection_version: version,
          token_enc: encryptSecret(value, key),
          obtained_at: new Date(),
          expires_at: new Date(expiresAt),
        };
        await this.db
          .insertInto('stp.rooroo_session')
          .values({ connection_id: 1, ...values })
          .onConflict((oc) => oc.column('connection_id').doUpdateSet(values))
          .execute();
      },
      clear: async () => {
        await this.db.deleteFrom('stp.rooroo_session').where('connection_id', '=', 1).execute();
      },
    };
  }
}
