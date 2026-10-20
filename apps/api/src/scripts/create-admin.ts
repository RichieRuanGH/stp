import { NestFactory } from '@nestjs/core';
import { describePasswordProblems, PASSWORD_MAX_LENGTH, passwordProblems } from '@stp/shared';
import { uuidv7 } from 'uuidv7';
import { AppModule } from '../app.module';
import { AuditService } from '../common/audit/audit.service';
import { DATABASE, SYSTEM_USER_ID, type Database } from '../common/db/db';
import { withTx } from '../common/db/with-tx';
import { PasswordService } from '../modules/auth/password.service';

/**
 * `node dist/main.js --create-admin <username> [--name "Display Name"] [--email address]`
 *
 * Creates an administrator and sets their password, which is typed at a hidden prompt and exists
 * nowhere else: not in an argument, not in the environment, not in a log or the shell history. The
 * person who will sign in is the one who types it.
 *
 * It does what the dev seed does for its admin — a user, the ADMIN role, and the audit events the
 * database insists on — plus the password, all in one transaction and in an order that matters:
 * the password first, the ADMIN role last (see the comment where it happens). Run it from a
 * terminal: the prompt needs one.
 *
 * Safe to run again: an existing user is never recreated, and one that already has a password is
 * left alone. A user left half-made by an earlier run (an administrator with no password) is
 * finished, not duplicated.
 */
/** A short login name, or an email address (the console's new users use their email). */
const USERNAME = /^([a-z0-9._-]{3,64}|[^@\s]+@[^@\s]+\.[^@\s]+)$/;

function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

/** Reads a line from the terminal with echo off. Refuses to run without a terminal. */
async function hidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    throw new Error('a terminal is needed: the password is typed at a hidden prompt');
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\u0003') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          reject(new Error('cancelled'));
          return;
        }
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          resolve(value);
          return;
        }
        if (c === '\u007f') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

export async function createAdmin(): Promise<void> {
  const args = process.argv.slice(process.argv.indexOf('--create-admin') + 1);
  const username = (args[0] ?? '').trim().toLowerCase();
  if (!USERNAME.test(username)) {
    throw new Error(
      'usage: --create-admin <email or username>  (an email, or 3 to 64 of a-z 0-9 . _ -)',
    );
  }
  const displayName = flag(args, '--name') ?? username.charAt(0).toUpperCase() + username.slice(1);
  // The column is required for a person, and unique. An email username is its own email.
  const email = (
    flag(args, '--email') ?? (username.includes('@') ? username : `${username}@example.invalid`)
  )
    .trim()
    .toLowerCase();

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get<Database>(DATABASE);
    const passwords = app.get(PasswordService);
    const audit = app.get(AuditService);

    const existing = await db
      .selectFrom('iam.user_account as u')
      .leftJoin('iam.local_credential as c', 'c.user_id', 'u.user_id')
      .select(['u.user_id', 'c.user_id as credential'])
      .where('u.username', '=', username)
      .executeTakeFirst();
    if (existing?.credential) {
      console.log(`"${username}" already exists and has a password; nothing was changed.`);
      return;
    }

    // The console's rule: 10 to 20 characters with an upper-case letter, a lower-case letter and a
    // special character, and at least the security policy's minimum length.
    const policyMin = (
      await db
        .selectFrom('iam.security_policy')
        .select('password_min_length')
        .executeTakeFirstOrThrow()
    ).password_min_length;

    // Asked for before anything is created, so a mistyped password leaves nothing half-made.
    const password = await hidden(
      `Password for ${username} (${policyMin} to ${PASSWORD_MAX_LENGTH} characters, with an upper-case letter, a lower-case letter and a special character): `,
    );
    const problems = passwordProblems(password, policyMin);
    if (problems.length > 0) {
      throw new Error(`the password needs: ${describePasswordProblems(problems, policyMin)}`);
    }
    if ((await hidden('Type it again: ')) !== password) throw new Error('the two do not match');
    const hash = await passwords.hash(password);

    const system = { userId: SYSTEM_USER_ID, requestId: 'create-admin' };
    const adminRole = await db
      .selectFrom('iam.role')
      .select('role_id')
      .where('role_code', '=', 'ADMIN')
      .executeTakeFirstOrThrow();

    /**
     * ONE transaction, in this order, and the order is the point.
     *
     * A user's first password is only accepted while the system is still being set up
     * (`iam.bootstrap_open()`: fewer than two active administrators) or through an approved
     * CREDENTIAL_RESET. The ADMIN role is therefore granted LAST: granted first, the new user is
     * the second administrator, the set-up window closes, and the password is refused — which is
     * how a first version of this command left an administrator with no way to sign in.
     *
     * If the user already holds the role (that half-made state), the role is taken off and put
     * back in the same transaction. Nothing outside it ever sees the user without the role.
     */
    const userId = await withTx(db, async (tx) => {
      let id = existing?.user_id;
      if (!id) {
        id = uuidv7();
        const user = await tx
          .insertInto('iam.user_account')
          .values({
            user_id: id,
            user_type: 'HUMAN',
            username,
            display_name: displayName,
            email,
            status: 'ACTIVE',
            created_by: SYSTEM_USER_ID,
            updated_by: SYSTEM_USER_ID,
          })
          .returning(['user_id', 'username', 'display_name', 'status'])
          .executeTakeFirstOrThrow();
        await audit.record(tx, {
          actor: system,
          eventType: 'RECORD_CREATED',
          objectTable: 'iam.user_account',
          objectId: id,
          after: user,
        });
      }

      const held = await tx
        .deleteFrom('iam.user_role')
        .where('user_id', '=', id)
        .where('role_id', '=', adminRole.role_id)
        .returning('user_id')
        .executeTakeFirst();

      await tx
        .insertInto('iam.local_credential')
        .values({
          user_id: id,
          user_type: 'HUMAN',
          password_hash: hash,
          pepper_version: 1,
          must_change_password: false,
        })
        .execute();
      // By the user themselves, as a self-service change will look. The password is not in it.
      await audit.record(tx, {
        actor: { userId: id, requestId: `create-admin-${id}` },
        eventType: 'PASSWORD_CHANGED',
        objectTable: 'iam.local_credential',
        objectId: id,
      });

      await tx
        .insertInto('iam.user_role')
        .values({
          user_id: id,
          user_type: 'HUMAN',
          role_id: adminRole.role_id,
          granted_by: SYSTEM_USER_ID,
        })
        .execute();
      // RECORD_CREATED rather than ROLE_GRANTED: that one is for a human actor only, and the
      // actor here is the system. The dev seed does the same.
      await audit.record(tx, {
        actor: system,
        eventType: held ? 'RECORD_UPDATED' : 'RECORD_CREATED',
        objectTable: 'iam.user_role',
        objectId: id,
        ...(held ? { before: { user_id: id, role_code: 'ADMIN' } } : {}),
        after: { user_id: id, role_code: 'ADMIN' },
        ...(held
          ? {
              detail: {
                note: 'role taken off and granted again in one transaction, so the first password could be set',
              },
            }
          : {}),
      });
      return id;
    });

    console.log(
      `Administrator "${username}" is ready (${userId}). Sign in on the console with the password you just typed.`,
    );
    if (email.endsWith('@example.invalid')) {
      console.log(`Its email is the placeholder ${email}; pass --email to give a real one.`);
    }
  } finally {
    await app.close();
  }
}
