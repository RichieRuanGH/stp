/**
 * The raw module's public surface. Other modules import from here, never from a repository:
 * `raw.*` is written in one place only (the developer guide, section 4), and
 * `stp.deposit_transaction` rows with status NEW are produced in one place only.
 */
export { RawModule } from './raw.module';
export { IntakeService } from './intake.service';
export type { IntakeResult, ReceiveInput } from './intake.service';
export { RawMessageService } from './raw-message.service';
export type { ChannelAdaptor, ConversionContext, ConversionResult } from './channel-adaptor';
export { operatorMessageOf } from './rejection-message';
export { CHANNEL_ADAPTORS } from './channel-adaptor';
export { ConnectorRegistry, CHANNEL_CONNECTORS } from './channel-connector';
export type {
  AuthFailure,
  AuthResult,
  ChannelConnector,
  WebhookRequest,
} from './channel-connector';
export type { UnifiedDepositMessage } from './unified-deposit-message';
export type { MessageTrace } from './raw-message.repository';
export type {
  AdaptorErrorInput,
  RawMessage,
  RawPayload,
  StoreRawMessageInput,
  StoreResult,
} from './raw.types';
export { WEBHOOK_SECRETS } from './webhook-secrets';
export type { WebhookSecretProvider } from './webhook-secrets';
