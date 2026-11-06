import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Zai signs a webhook as `HMAC-SHA256(secret, t + "." + body)`, base64url without padding, and
 * sends `Webhooks-signature: t=<unix seconds>,v=<signature>` (several `v` while a key rotates).
 * https://developer.hellozai.com/docs/verify-webhook-signatures
 *
 * Everything here is pure and never throws on input: the header is whatever an attacker sent.
 */

export interface ParsedSignatureHeader {
  /** Unix seconds, as Zai signed it. */
  readonly timestamp: number;
  readonly signatures: readonly string[];
}

export function parseSignatureHeader(header: string | undefined): ParsedSignatureHeader | null {
  if (!header) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === 't' && /^[0-9]{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v' && value !== '') signatures.push(value);
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/**
 * The timestamp is the string Zai sent, not a re-formatted number, and the body is the raw
 * bytes: signing a parsed-and-reserialised body would not match, since spacing and key order
 * may differ.
 */
export function signZai(secret: string, timestamp: string, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(timestamp)
    .update('.')
    .update(rawBody)
    .digest('base64url');
}

/** Constant-time comparison against every provided signature; length is checked first. */
export function anySignatureMatches(expected: string, provided: readonly string[]): boolean {
  const want = Buffer.from(expected);
  let matched = false;
  for (const candidate of provided) {
    const got = Buffer.from(candidate);
    // `timingSafeEqual` throws on different lengths, so a length mismatch is a plain "no".
    if (got.length === want.length && timingSafeEqual(got, want)) matched = true;
  }
  return matched;
}

export type WebhookVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'STALE' };

export interface VerifyWebhookInput {
  /** Every key to accept: two while a key is being rotated. */
  readonly secrets: readonly string[];
  /** The `Webhooks-signature` header as received. */
  readonly header: string | undefined;
  /** The body bytes exactly as received, before any JSON parsing. */
  readonly rawBody: Buffer;
  readonly receivedAt: Date;
  /** How far the signed timestamp may be from `receivedAt`, in seconds. */
  readonly toleranceSeconds: number;
}

/**
 * Checks a webhook delivery end to end: header shape, signature against every accepted key, and
 * the age of the signed timestamp. The caller decides what to do with the answer (and answers
 * "not configured" itself when it holds no key).
 */
export function verifyZaiWebhook(input: VerifyWebhookInput): WebhookVerification {
  const parsed = parseSignatureHeader(input.header);
  if (!parsed) return { ok: false, reason: 'MALFORMED' };

  // The header parser has proved the timestamp is plain digits, so the number prints back as
  // the same string Zai signed.
  const stamp = String(parsed.timestamp);
  const matches = input.secrets.some((key) =>
    anySignatureMatches(signZai(key, stamp, input.rawBody), parsed.signatures),
  );
  if (!matches) return { ok: false, reason: 'BAD_SIGNATURE' };

  const skewSeconds = Math.abs(input.receivedAt.getTime() / 1000 - parsed.timestamp);
  if (skewSeconds > input.toleranceSeconds) return { ok: false, reason: 'STALE' };
  return { ok: true };
}
