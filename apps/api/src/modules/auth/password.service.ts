import { Inject, Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/**
 * Password hashing, Argon2id with a pepper.
 *
 * The guide section 1 and `CLAUDE.md`: "Argon2id with pepper from the secret manager". The
 * pepper is passed as argon2's `secret`, which mixes it into the hash without appearing in
 * the stored string — so a stolen `iam.local_credential` table is not enough to test passwords
 * offline, because the pepper is only in the running process's environment.
 *
 * Parameters are argon2's defaults for everything except where the format matters: the stored
 * string must start with `$argon2id$`, which `local_credential_password_hash_check` enforces.
 * The cost settings travel inside the hash, so raising them later re-hashes on next login
 * rather than invalidating anything.
 */
@Injectable()
export class PasswordService {
  private readonly pepper: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pepper = Buffer.from(config.authPepper, 'utf8');
  }

  async hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id, secret: this.pepper });
  }

  /**
   * True when `password` matches `hash`.
   *
   * Returns false for a malformed hash instead of throwing: a corrupted or hand-edited row
   * should be a failed login, not a 500 on the login page — and a 500 there tells an attacker
   * that the username exists.
   */
  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password, { secret: this.pepper });
    } catch {
      return false;
    }
  }
}
