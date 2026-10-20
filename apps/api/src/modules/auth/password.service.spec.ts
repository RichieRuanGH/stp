import { PasswordService } from './password.service';

const PEPPER = 'a'.repeat(40);
const OTHER_PEPPER = 'b'.repeat(40);

const service = new PasswordService({ authPepper: PEPPER } as never);
const otherInstall = new PasswordService({ authPepper: OTHER_PEPPER } as never);

// Argon2id is deliberately slow; these are a handful of hashes, not a loop.
jest.setTimeout(30_000);

describe('PasswordService', () => {
  it('produces a hash the column will accept', async () => {
    // `local_credential_password_hash_check` is `password_hash LIKE '$argon2id$%'`. A hash in
    // any other format is refused at write time, so the algorithm is not a free choice.
    const hash = await service.hash('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
  });

  it('accepts the right password', async () => {
    const hash = await service.hash('correct horse battery staple');
    expect(await service.verify(hash, 'correct horse battery staple')).toBe(true);
  });

  it('rejects the wrong password', async () => {
    const hash = await service.hash('correct horse battery staple');
    expect(await service.verify(hash, 'Correct horse battery staple')).toBe(false);
    expect(await service.verify(hash, '')).toBe(false);
  });

  it('gives two different hashes for the same password', async () => {
    // Each hash carries its own salt. Identical hashes would tell anyone reading the table
    // which users share a password.
    const [a, b] = await Promise.all([service.hash('same'), service.hash('same')]);
    expect(a).not.toBe(b);
    expect(await service.verify(a, 'same')).toBe(true);
    expect(await service.verify(b, 'same')).toBe(true);
  });

  it('cannot verify a hash made with a different pepper', async () => {
    /**
     * The property the pepper exists for. A stolen database alone is not enough to test
     * passwords offline, because the pepper is not in it — it comes from the environment at
     * runtime (`CLAUDE.md`, guide section 11).
     *
     * It is also the reason `AUTH_PEPPER` has no default and cannot be changed casually:
     * every stored password becomes unverifiable at once.
     */
    const hash = await service.hash('correct horse battery staple');
    expect(await otherInstall.verify(hash, 'correct horse battery staple')).toBe(false);
  });

  it('returns false for a malformed hash rather than throwing', async () => {
    // A corrupted or hand-edited row must be a failed login, not a 500 on the login page.
    for (const bad of ['', 'not-a-hash', '$argon2id$garbage', '$2b$10$abcdefghijklmnopqrstuv']) {
      await expect(service.verify(bad, 'anything')).resolves.toBe(false);
    }
  });

  it('handles a long password and one with spaces and unicode', async () => {
    for (const password of ['  two words  ', '密码-with-ünïcode-🙂', 'x'.repeat(200)]) {
      const hash = await service.hash(password);
      expect(await service.verify(hash, password)).toBe(true);
    }
  });

  it('does not trim or normalise the password', async () => {
    // Whatever the person typed is what they typed. Trimming would let ' pw' and 'pw' both
    // open the account, which is a quiet weakening nobody asked for.
    const hash = await service.hash(' spaced ');
    expect(await service.verify(hash, 'spaced')).toBe(false);
    expect(await service.verify(hash, ' spaced ')).toBe(true);
  });
});
