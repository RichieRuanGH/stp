import { ApiProperty } from '@nestjs/swagger';

/** What a provider is told. Deliberately small: nothing here helps someone probing the endpoint. */
export class WebhookAck {
  @ApiProperty({
    description:
      'What was done with the message. `CONVERTED`: a deposit was created. `DUPLICATE`: already ' +
      'received, nothing done. `IGNORED`: stored, not a completed deposit. `PARSE_FAILED`: stored, ' +
      'could not be read; an operator will look. `ALREADY_PROCESSED`: the transaction is already ' +
      'on record.',
    enum: ['CONVERTED', 'DUPLICATE', 'IGNORED', 'PARSE_FAILED', 'ALREADY_PROCESSED'],
  })
  outcome!: 'CONVERTED' | 'DUPLICATE' | 'IGNORED' | 'PARSE_FAILED' | 'ALREADY_PROCESSED';

  @ApiProperty({
    required: false,
    description: 'The stored original, when one was stored. A bigint, carried as text.',
  })
  rawMessageId?: string;
}
