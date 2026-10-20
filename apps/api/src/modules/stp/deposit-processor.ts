import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { uuidv7 } from 'uuidv7';
import { CreditingService } from './crediting.service';
import { MatchEngineService } from './match-engine.service';

/**
 * Processes one deposit now, instead of waiting for the next five-minute tick.
 *
 * A deposit an operator has just entered by hand should not sit in NEW: they are looking at the
 * screen. This runs the same two steps as the schedule, for that one deposit — match it to a
 * customer through the whitelist, then credit it on RooRooEx if it matched — using the same
 * claims, leases and guards, so it cannot do anything the schedule could not, and cannot clash
 * with it: each takes what the other has not locked.
 *
 * Fire-and-forget. Crediting waits on Integral (a sign-in, an authenticator step), so the HTTP
 * answer to the operator must not wait for it; the result shows on the deposit once it is done.
 * A failure is logged, and loses nothing: the deposit is still NEW or PROCESSING, and the
 * schedule picks it up. Off wherever the schedule is off (`MATCH_ENGINE_ENABLED`), so a test, or
 * a process not meant to move deposits, never starts work of its own.
 */
@Injectable()
export class DepositProcessor {
  private readonly log = new Logger(DepositProcessor.name);

  constructor(
    private readonly engine: MatchEngineService,
    private readonly crediting: CreditingService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Starts processing `txnId` and returns at once. Never throws. */
  kick(txnId: string): void {
    if (!this.config.matchEngineEnabled) return;
    void this.process(txnId).catch((err: unknown) => {
      this.log.error({ txnId, err }, 'immediate processing failed; the schedule will retry');
    });
  }

  private async process(txnId: string): Promise<void> {
    const runId = uuidv7();
    await this.engine.runOnce(runId, { batchSize: 1, onlyTxnId: txnId });
    await this.crediting.runOnce(runId, { onlyTxnId: txnId });
  }
}
