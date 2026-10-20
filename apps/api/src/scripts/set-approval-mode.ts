import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DATABASE, type Database } from '../common/db/db';
import { PolicyService } from '../modules/iam/policy/policy.service';

/**
 * `node dist/main.js --set-approval-mode <TYPE>[,<TYPE>…] <LOG_ONLY|DUAL_APPROVAL> --as <username>`
 *
 * The same change the Access policy page makes, from a terminal: through `PolicyService`, as a
 * named administrator, with the audit event the schema requires. For when the page cannot be used
 * (or a batch of settings is easier said than clicked).
 */
export async function setApprovalMode(): Promise<void> {
  const args = process.argv.slice(process.argv.indexOf('--set-approval-mode') + 1);
  const types = (args[0] ?? '').split(',').filter(Boolean);
  const mode = args[1];
  const asIndex = args.indexOf('--as');
  const username = asIndex === -1 ? '' : (args[asIndex + 1] ?? '').trim().toLowerCase();
  if (types.length === 0 || (mode !== 'LOG_ONLY' && mode !== 'DUAL_APPROVAL') || !username) {
    throw new Error(
      'usage: --set-approval-mode <TYPE>[,<TYPE>…] <LOG_ONLY|DUAL_APPROVAL> --as <username>',
    );
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get<Database>(DATABASE);
    const policy = app.get(PolicyService);
    const user = await db
      .selectFrom('iam.user_account')
      .select('user_id')
      .where('username', '=', username)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!user) throw new Error(`no such user: ${username}`);
    const actor = { userId: user.user_id, requestId: 'set-approval-mode' };
    for (const type of types) {
      await policy.setApprovalMode(type, mode, actor);
      console.log(`${type} -> ${mode}`);
    }
  } finally {
    await app.close();
  }
}
