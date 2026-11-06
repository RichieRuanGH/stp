import { Inject, Injectable, Logger } from '@nestjs/common';
import { uuidv7 } from 'uuidv7';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { WithdrawalSenderService } from './withdrawal-sender.service';

/**
 * Sends one withdrawal now, instead of waiting for the next five-minute tick.
 *
 * The operator who has just saved it is looking at the screen. Fire-and-forget, as for a deposit:
 * the debit waits on Integral (a sign-in, an authenticator step), so the answer to the operator
 * must not. A failure is logged and loses nothing, because the order is still PENDING or
 * PROCESSING and the sweep deals with both. Off wherever the schedule is off.
 */
@Injectable()
export class WithdrawalProcessor {
  private readonly log = new Logger(WithdrawalProcessor.name);

  constructor(
    private readonly sender: WithdrawalSenderService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Starts sending `withdrawalId` and returns at once. Never throws. */
  kick(withdrawalId: string): void {
    if (!this.config.matchEngineEnabled) return;
    void this.sender.runOnce(uuidv7(), { onlyWithdrawalId: withdrawalId }).catch((err: unknown) => {
      this.log.error(
        { withdrawalId, err },
        'immediate sending failed; the schedule will pick it up',
      );
    });
  }
}
