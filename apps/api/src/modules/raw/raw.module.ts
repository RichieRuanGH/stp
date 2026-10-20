import { Module } from '@nestjs/common';
import { ManualAdaptor } from './adaptors/manual.adaptor';
import { CHANNEL_ADAPTORS, type ChannelAdaptor } from './channel-adaptor';
import { IntakeService } from './intake.service';
import { RawMessageService } from './raw-message.service';

/**
 * The raw intake layer: original → unified → central transaction table.
 *
 * No controller. The inbound-data pages are not in this sprint (`CLAUDE.md`), and endpoints
 * nobody calls are untested code that looks finished. What this module exports is
 * `IntakeService`, which is how the deposits endpoint and, later, each webhook handler use it.
 *
 * `CHANNEL_ADAPTORS` is a list rather than a switch statement, so adding BCB, CApay or
 * Fireblocks is one new file plus one line here.
 */
@Module({
  providers: [
    ManualAdaptor,
    {
      provide: CHANNEL_ADAPTORS,
      useFactory: (manual: ManualAdaptor): readonly ChannelAdaptor[] => [manual],
      inject: [ManualAdaptor],
    },
    RawMessageService,
    IntakeService,
  ],
  exports: [IntakeService, RawMessageService],
})
export class RawModule {}
