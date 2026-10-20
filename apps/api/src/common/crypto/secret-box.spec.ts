import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret, parseSecretKey, SecretBoxError } from './secret-box';

const key = randomBytes(32);
const keyText = key.toString('base64');

describe('secret box', () => {
  it('gives back what was stored, and stores nothing readable', () => {
    const stored = encryptSecret('pa55 wörd', key);
    expect(stored).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(stored).not.toContain('pa55');
    expect(decryptSecret(stored, key)).toBe('pa55 wörd');
  });

  it('encrypts the same secret differently each time', () => {
    expect(encryptSecret('same', key)).not.toBe(encryptSecret('same', key));
  });

  it('refuses a different key, an edited value and a wrong format, naming no secret', () => {
    const stored = encryptSecret('secret-value', key);
    const [v, iv, tag, data] = stored.split(':');
    const flipped = Buffer.from(data as string, 'base64');
    flipped[0] = (flipped[0] as number) ^ 1;

    for (const bad of [
      () => decryptSecret(stored, randomBytes(32)),
      () => decryptSecret([v, iv, tag, flipped.toString('base64')].join(':'), key),
      () => decryptSecret('plaintext-password', key),
    ]) {
      expect(bad).toThrow(SecretBoxError);
      expect(bad).not.toThrow(/secret-value|plaintext-password/);
    }
  });

  it('accepts only base64 of exactly 32 bytes as a key', () => {
    expect(parseSecretKey(`${keyText}\n`).equals(key)).toBe(true);
    // A loader that drops the trailing `=` must not make a good key unusable.
    expect(parseSecretKey(keyText.replace(/=+$/, '')).equals(key)).toBe(true);
    for (const bad of ['', 'short', randomBytes(16).toString('base64'), `${keyText}!`]) {
      expect(() => parseSecretKey(bad)).toThrow(SecretBoxError);
    }
  });
});
