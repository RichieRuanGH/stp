import { Inject, Injectable } from '@nestjs/common';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { ConfiguredRooRooExClient } from './configured-client';

/** What a login check found. It never carries the token, the password or an OTP. */
export interface LoginCheck {
  readonly ok: boolean;
  /** Why it failed, in Integral's own codes where it gave any. Null when it worked. */
  readonly reason: string | null;
  /** When the new session token expires. Null when it failed. */
  readonly expiresAt: string | null;
  readonly checkedAt: string;
}

/**
 * Proves the saved RooRooEx connection by signing in to Integral for real: user and password,
 * then the OTP computed from the saved authenticator seed. Moves no money.
 *
 * It works whatever the server's mode and whether or not the connection is switched on — that is
 * the point of it: the account can be proved before anything is allowed to credit. A success
 * replaces the stored (sealed) session token, which later calls then reuse. It spends one OTP
 * step, and a wrong password counts as a failed login on Integral's side, so it is run on
 * request and never on a schedule.
 */
@Injectable()
export class RooRooLoginCheckService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly client: ConfiguredRooRooExClient,
    private readonly audit: AuditService,
  ) {}

  async check(actor: AuditActor): Promise<LoginCheck> {
    const result = await this.client.verifyLogin();
    const checkedAt = new Date().toISOString();

    await withTx(this.db, (tx) =>
      this.audit.record(tx, {
        actor,
        eventType: 'ROOROO_CALLED',
        outcome: result.ok ? 'SUCCESS' : 'FAILED',
        objectTable: 'stp.rooroo_connection',
        objectId: '1',
        detail: {
          call: 'signIn',
          purpose: 'connection check',
          ok: result.ok,
          ...(result.ok
            ? { expiresAt: result.expiresAt.toISOString() }
            : { reason: result.reason }),
        },
      }),
    );

    return result.ok
      ? { ok: true, reason: null, expiresAt: result.expiresAt.toISOString(), checkedAt }
      : { ok: false, reason: result.reason, expiresAt: null, checkedAt };
  }
}
