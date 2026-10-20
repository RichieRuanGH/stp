import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Thrown when a key or a stored secret is unusable. The message never carries either. */
export class SecretBoxError extends Error {
  override readonly name = 'SecretBoxError';
}

const VERSION = 'v1';
const KEY_BYTES = 32;

/**
 * The key for the box: base64 of exactly 32 random bytes (`openssl rand -base64 32`).
 *
 * Strict on purpose. A key derived from any string would accept a short, guessable one without a
 * word, and a secret stored under it would only look protected.
 */
export function parseSecretKey(raw: string): Buffer {
  const text = raw.trim();
  const key = Buffer.from(text, 'base64');
  // `Buffer.from` skips characters that are not base64 instead of refusing them, so the length
  // alone would accept a string with junk in it. Re-encoding must give back what was typed.
  // The `=` padding is not compared: some ways of loading a .env file drop a trailing `=`, and
  // 32 bytes encode to the same 43 characters with or without it.
  const bare = (v: string) => v.replace(/=+$/, '');
  if (key.length !== KEY_BYTES || bare(key.toString('base64')) !== bare(text)) {
    throw new SecretBoxError('the key must be base64 of exactly 32 bytes');
  }
  return key;
}

/**
 * Encrypts a secret for storage: AES-256-GCM with a fresh random nonce, as
 * `v1:<nonce>:<tag>:<ciphertext>` (base64 parts). The same format as the existing Balance Ops
 * system uses for its Integral password, so one tool can read both.
 *
 * Authenticated: a stored value that was edited, or opened with the wrong key, fails to decrypt
 * rather than yielding garbage.
 */
export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    VERSION,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    data.toString('base64'),
  ].join(':');
}

/** The secret inside a stored value. Throws a `SecretBoxError` that names no secret. */
export function decryptSecret(stored: string, key: Buffer): string {
  const [version, iv, tag, data, ...rest] = stored.trim().split(':');
  if (version !== VERSION || !iv || !tag || !data || rest.length > 0) {
    throw new SecretBoxError('the stored secret is not in the v1 format');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new SecretBoxError('the stored secret cannot be decrypted with this key');
  }
}
