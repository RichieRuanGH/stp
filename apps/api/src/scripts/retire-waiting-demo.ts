import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DATABASE, type Database } from '../common/db/db';
import { CustomersService } from '../modules/customers/customers.service';
import { WhitelistService } from '../modules/customers/whitelist.service';
import { ResolveService } from '../modules/stp/resolve.service';

/**
 * `node dist/main.js --retire-waiting-demo --as <username> [--apply]`
 *
 * Takes the data made by `--seed-waiting-demo` out of use, through the same services the console
 * calls: its deposits (`WC-…`) are marked FAILED, its whitelist entries disabled, and its customers
 * (`WC Demo …`) closed. Without `--apply` it only lists what it would do.
 *
 * Two limits, both the system's own rules, not this script's:
 *   - a deposit that RooRooEx accepted a credit for cannot be marked failed (`CREDITED_CANNOT_FAIL`),
 *     so it is listed and left;
 *   - a customer with a deposit that is not DONE or FAILED cannot be closed, so it is SUSPENDED
 *     instead, which also stops it being credited.
 */
export async function retireWaitingDemo(): Promise<void> {
  const args = process.argv.slice(process.argv.indexOf('--retire-waiting-demo') + 1);
  const asIndex = args.indexOf('--as');
  const username = asIndex === -1 ? '' : (args[asIndex + 1] ?? '').trim().toLowerCase();
  if (!username) throw new Error('usage: --retire-waiting-demo --as <username> [--apply]');
  const apply = args.includes('--apply');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get<Database>(DATABASE);
    const customers = app.get(CustomersService);
    const whitelist = app.get(WhitelistService);
    const resolve = app.get(ResolveService, { strict: false });

    const user = await db
      .selectFrom('iam.user_account')
      .select('user_id')
      .where('username', '=', username)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!user) throw new Error(`no such user: ${username}`);
    const actor = { userId: user.user_id, requestId: 'retire-waiting-demo' };

    const waiting = await db
      .selectFrom('stp.deposit_transaction as d')
      .select([
        'd.txn_id',
        'd.provider_txn_id',
        (eb) =>
          eb
            .exists(
              eb
                .selectFrom('stp.rooroo_call_log as l')
                .select('l.call_id')
                .whereRef('l.txn_id', '=', 'd.txn_id')
                .where('l.result', '=', 'SUCCESS'),
            )
            .as('credited'),
      ])
      .where('d.provider_txn_id', 'like', 'WC-%')
      .where('d.status', '=', 'WAITING_CONFIRM')
      .orderBy('d.created_at')
      .execute();
    const closable = waiting.filter((d) => !d.credited);
    const credited = waiting.filter((d) => d.credited);

    const demoCustomers = await db
      .selectFrom('customer.customer')
      .select(['customer_id', 'customer_name', 'status'])
      .where('customer_name', 'like', 'WC Demo %')
      .where('status', 'not in', ['CLOSED', 'DELETED'])
      .orderBy('created_at')
      .execute();
    // Entries of every demo customer, including ones already closed: closing a customer leaves
    // its whitelist entries active.
    const allDemo = await db
      .selectFrom('customer.customer')
      .select('customer_id')
      .where('customer_name', 'like', 'WC Demo %')
      .execute();
    const ids = allDemo.map((c) => c.customer_id);
    const entries =
      ids.length === 0
        ? []
        : await db
            .selectFrom('customer.whitelist_entry')
            .select(['entry_id', 'label'])
            .where('customer_id', 'in', ids)
            .where('status', '=', 'ACTIVE')
            .execute();

    console.log(`${apply ? 'Marking failed' : 'Would mark failed'} ${closable.length} deposits:`);
    for (const d of closable) console.log(`  ${d.provider_txn_id}`);
    console.log(`Left as they are (RooRooEx accepted a credit): ${credited.length}`);
    for (const d of credited) console.log(`  ${d.provider_txn_id}`);
    console.log(
      `Disabling ${entries.length} whitelist entries; closing or suspending ${demoCustomers.length} customers.`,
    );
    for (const c of demoCustomers) console.log(`  ${c.customer_name}  (${c.status})`);
    if (!apply) {
      console.log('Nothing was changed. Run again with --apply to do it.');
      return;
    }

    for (const d of closable) {
      await resolve.markFailed(d.txn_id, 'Waiting Confirm demo data cleared.', actor);
    }
    for (const e of entries) await whitelist.update(e.entry_id, { status: 'DISABLED' }, actor);
    for (const c of demoCustomers) {
      try {
        await customers.update(c.customer_id, { status: 'CLOSED' }, actor);
      } catch (e) {
        // Still has a deposit that is not Done or Failed: suspend it, which also stops credits.
        if ((e as { code?: string }).code !== 'CUSTOMER_HAS_OPEN_DEPOSITS') throw e;
        if (c.status !== 'SUSPENDED') {
          await customers.update(c.customer_id, { status: 'SUSPENDED' }, actor);
        }
        console.log(`  ${c.customer_name}: has an open deposit, suspended instead of closed`);
      }
    }
    console.log('Done.');
  } finally {
    await app.close();
  }
}
