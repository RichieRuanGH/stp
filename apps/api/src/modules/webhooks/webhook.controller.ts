import { Controller, HttpCode, Inject, Logger, Param, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { DATABASE, SYSTEM_USER_ID, type Database } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { requestIdOf } from '../../common/http/request-id.middleware';
import { Webhook } from '../auth/session.guard';
import { ConnectorRegistry, IntakeService } from '../raw';
import { isChannelSourceActive } from './webhook-channel.repository';
import { WebhookAck } from './webhook-response';

/** Errors that mean "this deposit is already on record" rather than "this message is bad". */
const ALREADY_ON_RECORD = new Set(['DUPLICATE_TRANSACTION_ID', 'DUPLICATE_TX_HASH']);

/**
 * The one endpoint every webhook channel shares.
 *
 * The order is the point: pick the connector, check the signature, and only then touch the
 * database. A forged request is refused before it can cost a query, and nothing it carries is
 * stored. After that the message goes through the same `IntakeService` as a manual entry, so a
 * webhook deposit and a typed one are indistinguishable downstream.
 *
 * Answers 200 for every message that was understood, including ones that could not be read
 * (`PARSE_FAILED`): a provider retries on any other answer, and retrying an unreadable message
 * cannot fix it. It is recorded for an operator instead. A genuine failure on our side answers
 * 500 so the provider does retry; the event id makes that retry safe.
 */
@ApiTags('Webhooks')
@Controller('api/v1/webhooks')
export class WebhookController {
  private readonly log = new Logger(WebhookController.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ConnectorRegistry,
    private readonly intake: IntakeService,
  ) {}

  @Webhook()
  @Post(':channel')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'receiveWebhook',
    summary: 'Receive a provider webhook',
    description:
      "Called by a payment provider, not by the console. Authenticated by the provider's " +
      'signature (for Zai, the `Webhooks-signature` header), not by a session. The original body ' +
      'is stored byte for byte, and a message already received is acknowledged without being ' +
      'processed again.\n\n' +
      '`401` bad, missing or stale signature (nothing is stored). `403 CHANNEL_DISABLED` the ' +
      'channel or its source is switched off. `404` no such channel. `503` the channel has no ' +
      'signing key configured.',
  })
  @ApiParam({ name: 'channel', example: 'zai', description: 'The channel code, in lower case.' })
  @ApiOkResponse({ type: WebhookAck })
  async receive(@Param('channel') channel: string, @Req() req: Request): Promise<WebhookAck> {
    // Taken first: a transaction's `now()` is its start time, not this moment.
    const receivedAt = new Date();

    const connector = this.registry.get(channel.toUpperCase());
    if (!connector) throw new ApiError(404, 'UNKNOWN_CHANNEL', 'No such channel.');

    // A raw parser is registered for this path in `configureApp`; an empty body leaves `{}`.
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      headers[name] = Array.isArray(value) ? value.join(',') : value;
    }

    const auth = connector.authenticate({ rawBody, headers, receivedAt });
    if (!auth.ok) {
      if (auth.reason === 'NOT_CONFIGURED') {
        this.log.error(`webhook for ${connector.channelCode} refused: no signing key configured`);
        throw new ApiError(503, 'WEBHOOK_NOT_CONFIGURED', 'This channel is not set up to receive.');
      }
      // The reason goes to the log, never to the caller: it would tell a forger what to fix.
      this.log.warn(
        `webhook for ${connector.channelCode} refused (${auth.reason}), request ${requestIdOf(req)}`,
      );
      throw new ApiError(401, 'WEBHOOK_UNAUTHENTICATED', 'The request could not be authenticated.');
    }

    if (!(await isChannelSourceActive(this.db, connector.channelCode, connector.sourceAddress))) {
      throw new ApiError(403, 'CHANNEL_DISABLED', 'This channel is switched off.');
    }

    const payloadText = rawBody.toString('utf8');
    let payload: unknown;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      throw new ApiError(400, 'BODY_NOT_JSON', 'The request body is not JSON.');
    }

    const requestId = requestIdOf(req);
    try {
      const result = await withTx(this.db, (tx) =>
        this.intake.receive(
          tx,
          {
            channelCode: connector.channelCode,
            sourceAddress: connector.sourceAddress,
            eventId: connector.eventId(payload, rawBody),
            receivedAt,
            payloadText,
            payload,
          },
          { userId: SYSTEM_USER_ID, requestId },
        ),
      );
      return { outcome: result.outcome, rawMessageId: result.rawMessageId };
    } catch (e) {
      if (e instanceof ApiError && ALREADY_ON_RECORD.has(e.code)) {
        // The deposit is already the record of this transaction (`CLAUDE.md`: a duplicate stores
        // nothing). Acknowledge so the provider stops retrying.
        this.log.warn(`webhook ${connector.channelCode}: ${e.code}, request ${requestId}`);
        return { outcome: 'ALREADY_PROCESSED' };
      }
      throw e;
    }
  }
}
