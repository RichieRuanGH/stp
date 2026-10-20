import { sql } from 'kysely';
import { AuditService } from '../audit/audit.service';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { withTx } from './with-tx';

const db = testDatabase();
/**
 * The audit event is written through the service rather than by hand. kysely-codegen types
 * `audit.event_log.event_id`, `occurred_at`, `txid`, `prev_hash` and `row_hash` as required on
 * insert, because they have no column DEFAULT — `audit.chain_event` sets them. So the query
 * builder cannot express a correct insert into that table at all, which is one reason
 * `AuditService` uses a parameterised `sql` statement.
 */
const audit = new AuditService();

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

/** A raw message that satisfies every BEFORE-insert rule, so only COMMIT-time rules are left. */
const manualMessage = (eventId: string) => ({
  channel_code: 'MANUAL',
  source_address: 'CONSOLE',
  event_id: eventId,
  payload_text: '{"probe":true}',
  payload: JSON.stringify({ probe: true }),
  entered_by: DEV_OPERATOR_ID,
});

const countMessages = async (eventId: string): Promise<number> => {
  const row = await db
    .selectFrom('raw.raw_message')
    .select(db.fn.countAll<string>().as('n'))
    .where('event_id', '=', eventId)
    .executeTakeFirstOrThrow();
  return Number(row.n);
};

describe('withTx', () => {
  it('commits the work when it returns', async () => {
    const eventId = uniqueId('withtx-commit');
    const id = await withTx(db, async (tx) => {
      const row = await tx
        .insertInto('raw.raw_message')
        .values(manualMessage(eventId))
        .returning('raw_message_id')
        .executeTakeFirstOrThrow();
      // The deferred trigger needs this event in the same transaction.
      await audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId: eventId },
        eventType: 'DEPOSIT_MANUAL_ENTERED',
        objectTable: 'raw.raw_message',
        objectId: String(row.raw_message_id),
        after: { event_id: eventId },
      });
      return row.raw_message_id;
    });

    expect(id).toBeDefined();
    expect(await countMessages(eventId)).toBe(1);
  });

  it('rolls the work back and rethrows when the callback throws', async () => {
    const eventId = uniqueId('withtx-throw');
    const boom = new Error('deliberate failure after the insert');

    await expect(
      withTx(db, async (tx) => {
        await tx.insertInto('raw.raw_message').values(manualMessage(eventId)).execute();
        throw boom;
      }),
    ).rejects.toBe(boom);

    // The row was inserted before the throw. If it survived, every failed deposit would leave
    // a partial record behind.
    expect(await countMessages(eventId)).toBe(0);
  });

  /**
   * The rule that makes this helper necessary rather than decorative. `trg_audit_manual_raw`
   * is DEFERRABLE INITIALLY DEFERRED: a manual raw message with no `DEPOSIT_MANUAL_ENTERED`
   * audit event is accepted by the INSERT and refused at COMMIT. Code that treats "the insert
   * returned" as "the write happened" would report success for a deposit that does not exist.
   */
  it('surfaces a failure raised at COMMIT, not just one thrown by the callback', async () => {
    const eventId = uniqueId('withtx-deferred');

    await expect(
      withTx(db, async (tx) => {
        // No audit event: the deferred trigger will refuse this at COMMIT.
        await tx.insertInto('raw.raw_message').values(manualMessage(eventId)).execute();
      }),
    ).rejects.toThrow(/DEPOSIT_MANUAL_ENTERED/);

    expect(await countMessages(eventId)).toBe(0);
  });

  /**
   * Given a transaction, the work joins it instead of opening a second one. A nested
   * `withTx` that opened its own connection would commit independently of its caller: the
   * outer transaction could roll back while the inner one stayed, which is the partial write
   * every rule in this schema is built to prevent.
   */
  it('joins an open transaction rather than opening another', async () => {
    const eventId = uniqueId('withtx-nested');

    await expect(
      withTx(db, async (outer) => {
        await withTx(outer, async (inner) => {
          expect(inner).toBe(outer);
          await inner.insertInto('raw.raw_message').values(manualMessage(eventId)).execute();
        });
        throw new Error('outer rolls back');
      }),
    ).rejects.toThrow('outer rolls back');

    expect(await countMessages(eventId)).toBe(0);
  });

  /**
   * Amounts are `numeric(38,18)`. `pg` returns numeric as a string, and this test is here so
   * that a type parser added later for convenience cannot turn amounts into floats quietly.
   */
  it('returns numeric and bigint as strings, never as JavaScript numbers', async () => {
    const row = await sql<{
      amount: unknown;
      big: unknown;
    }>`select 12400.123456789012345678::numeric(38,18) as amount, 9007199254740993::bigint as big`
      .execute(db)
      .then((r) => r.rows[0]);

    expect(typeof row?.amount).toBe('string');
    expect(row?.amount).toBe('12400.123456789012345678');
    expect(typeof row?.big).toBe('string');
    // The value is above Number.MAX_SAFE_INTEGER: as a number it would come back as ...992.
    expect(row?.big).toBe('9007199254740993');
  });
});
