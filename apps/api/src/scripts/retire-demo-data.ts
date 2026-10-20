import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DATABASE, type Database } from '../common/db/db';
import { CustomersService } from '../modules/customers/customers.service';
import { WhitelistService } from '../modules/customers/whitelist.service';
import { ResolveService } from '../modules/stp/resolve.service';

/**
 * `node dist/main.js --retire-demo-data --as <username> [--apply]`
 *
 * Takes the sample data out of use: unmatched deposits still waiting are marked FAILED, customers
 * are CLOSED and whitelist entries DISABLED, through the same services the console calls, so each change writes its
 * change-log row and audit event. Without `--apply` it only lists what it would change.
 *
 * Why retire and not delete. The customer book is history: `customer.change_log` refuses UPDATE
 * and DELETE by trigger, and deposits, match attempts and approvals hold foreign keys to a
 * customer. A row that was ever created cannot be removed without destroying that history, and
 * the audit trail is not something this command may weaken. A closed customer cannot be credited
 * and a disabled entry cannot match, which is all "cleared" has to mean for the system.
 *
 * What counts as a sample customer: no RooRooEx account (it could never be credited, and every
 * sample was created before accounts existed) AND no deposit has ever been matched to it. A
 * customer with an account or a deposit is real data and is never touched. Whitelist entries are
 * those of the customers chosen. A sample deposit is one still WAITING_CONFIRM with no customer and
 * no credit accepted by RooRooEx; a deposit that was credited is real money and is never touched
 * (it could not be failed anyway). Safe to run again: closed customers and disabled entries are
 * not picked up.
 */
export async function retireDemoData(): Promise<void> {
  const args = process.argv.slice(process.argv.indexOf('--retire-demo-data') + 1);
  const asIndex = args.indexOf('--as');
  const username = asIndex === -1 ? '' : (args[asIndex + 1] ?? '').trim().toLowerCase();
  if (!username) throw new Error('usage: --retire-demo-data --as <username> [--apply]');
  const apply = args.includes('--apply');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get<Database>(DATABASE);
    const customers = app.get(CustomersService);
    const whitelist = app.get(WhitelistService);

    const user = await db
      .selectFrom('iam.user_account')
      .select('user_id')
      .where('username', '=', username)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!user) throw new Error(`no such user: ${username}`);
    const actor = { userId: user.user_id, requestId: 'retire-demo-data' };

    const resolve = app.get(ResolveService, { strict: false });

    const deposits = await db
      .selectFrom('stp.deposit_transaction as d')
      .select(['d.txn_id', 'd.provider_txn_id'])
      .where('d.status', '=', 'WAITING_CONFIRM')
      .where('d.customer_id', 'is', null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('stp.rooroo_call_log as l')
              .select('l.call_id')
              .whereRef('l.txn_id', '=', 'd.txn_id')
              .where('l.result', '=', 'SUCCESS'),
          ),
        ),
      )
      .orderBy('d.created_at')
      .execute();

    const targets = await db
      .selectFrom('customer.customer as c')
      .select(['c.customer_id', 'c.customer_name', 'c.status'])
      .where('c.status', 'not in', ['CLOSED', 'DELETED'])
      .where('c.ledger_provider', 'is', null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('stp.deposit_transaction as d')
              .select('d.txn_id')
              .whereRef('d.customer_id', '=', 'c.customer_id'),
          ),
        ),
      )
      .orderBy('c.created_at')
      .execute();

    const ids = targets.map((t) => t.customer_id);
    const entries =
      ids.length === 0
        ? []
        : await db
            .selectFrom('customer.whitelist_entry')
            .select(['entry_id', 'customer_id', 'label'])
            .where('customer_id', 'in', ids)
            .where('status', '=', 'ACTIVE')
            .orderBy('created_at')
            .execute();

    console.log(`${apply ? 'Retiring' : 'Would retire'} ${deposits.length} waiting deposits:`);
    for (const d of deposits) console.log(`  deposit   ${d.txn_id}  ${d.provider_txn_id}`);
    console.log(`and ${targets.length} customers:`);
    for (const t of targets) console.log(`  customer  ${t.customer_id}  ${t.customer_name}`);
    console.log(`and disable ${entries.length} whitelist entries:`);
    for (const e of entries) console.log(`  entry     ${e.entry_id}  ${e.label}`);
    if (!apply) {
      console.log('Nothing was changed. Run again with --apply to do it.');
      return;
    }

    for (const d of deposits) {
      await resolve.markFailed(d.txn_id, 'Sample data cleared by an operator.', actor);
    }
    // Entries first: a customer is closed with nothing live hanging off it.
    for (const e of entries) await whitelist.update(e.entry_id, { status: 'DISABLED' }, actor);
    for (const t of targets) await customers.update(t.customer_id, { status: 'CLOSED' }, actor);
    console.log('Done.');
  } finally {
    await app.close();
  }
}
