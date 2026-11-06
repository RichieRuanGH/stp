import { Module } from '@nestjs/common';
import { RawModule } from '../raw';
import { WebhookController } from './webhook.controller';

/** The shared webhook endpoint. Channels register their connector in `RawModule`. */
@Module({
  imports: [RawModule],
  controllers: [WebhookController],
})
export class WebhooksModule {}
