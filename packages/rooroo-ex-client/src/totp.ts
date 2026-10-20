import { createHmac } from 'node:crypto';

/**
 * Time-based one-time passwords (RFC 6238): HMAC-SHA1, 30-second steps, 6 digits — what an
 * authenticator app produces from the same seed.
 *
 * Integral asks for one at sign-in and again in every deposit and withdrawal, so the seed of the
 * broker user's authenticator is held as a secret and the code computed at the moment of use.
 */

const STEP_SECONDS = 30;
const DIGITS = 6;

/** Decodes an RFC 4648 base32 seed, as authenticator apps show it. Spaces and case ignored. */
export function decodeBase32(seed: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = seed.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const index = alphabet.indexOf(ch);
    if (index === -1) throw new Error('TOTP seed is not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * Whether a seed is one an authenticator could have produced: base32, and long enough to be a
 * real key (16 characters, 10 bytes, is the usual minimum). Says nothing about whether Integral
 * issued it; that only a sign-in can show.
 */
export function isValidTotpSeed(seed: string): boolean {
  try {
    return decodeBase32(seed).length >= 10;
  } catch {
    return false;
  }
}

/** The code for one time step. */
export function totpAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((hmac[offset] ?? 0) & 0x7f) << 24) |
    ((hmac[offset + 1] ?? 0) << 16) |
    ((hmac[offset + 2] ?? 0) << 8) |
    (hmac[offset + 3] ?? 0);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

export function stepAt(epochMs: number): number {
  return Math.floor(epochMs / 1000 / STEP_SECONDS);
}

/** Supplies codes, never the same time step twice. */
export interface OtpProvider {
  next(): Promise<string>;
}

/**
 * TOTP from a seed, one code per step.
 *
 * A code is never handed out twice: whether Integral accepts a code it has already seen is not
 * documented, and a refused OTP on a deposit is a failed credit. When the current step's code is
 * spent, this waits for the next step (at most 30 seconds).
 */
export class TotpOtpProvider implements OtpProvider {
  private readonly key: Buffer;
  private lastStep = -1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    seed: string,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.key = decodeBase32(seed);
  }

  next(): Promise<string> {
    // Serialised, so two callers at once cannot both take the same step.
    const issued = this.queue.then(() => this.issue());
    this.queue = issued.catch(() => undefined);
    return issued;
  }

  private async issue(): Promise<string> {
    let step = stepAt(this.now());
    if (step <= this.lastStep) {
      const nextStepAt = (this.lastStep + 1) * STEP_SECONDS * 1000;
      await this.sleep(Math.max(0, nextStepAt - this.now()));
      step = this.lastStep + 1;
    }
    this.lastStep = step;
    return totpAt(this.key, step);
  }
}
