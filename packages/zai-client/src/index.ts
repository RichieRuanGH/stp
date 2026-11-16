/**
 * The Zai client's public surface.
 *
 * Self-contained: it depends on Node's `fetch` and `crypto` only, reads no environment, and knows
 * nothing of NestJS, a database or the rest of this repository. To reuse it elsewhere, copy this
 * folder (see README.md).
 *
 *   const zai = createZaiClient(zaiConfigFromEnv(process.env));
 *   const { users } = await zai.users.show('buyer-1');
 *
 * Webhook deliveries are checked with `verifyZaiWebhook`.
 */
export { createZaiClient, type CreateZaiClientOptions, type ZaiClient } from './client';
export { checkZaiStatus } from './status';
export {
  DEFAULT_TIMEOUT_MS,
  ZAI_PRELIVE_URLS,
  ZaiConfigError,
  zaiConfigFromEnv,
  type ZaiConfig,
} from './config';
export { ZaiApiError, ZaiAuthError, ZaiNetworkError } from './errors';
export type { FetchLike } from './auth';
export type { ZaiAnswer, ZaiHost, ZaiRequest } from './http';
export {
  anySignatureMatches,
  parseSignatureHeader,
  signZai,
  verifyZaiWebhook,
  type ParsedSignatureHeader,
  type VerifyWebhookInput,
  type WebhookVerification,
} from './webhook-signature';
export type * from './types';
