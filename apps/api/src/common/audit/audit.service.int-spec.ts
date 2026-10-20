import { sql } from 'kysely';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  openTestSession,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { SYSTEM_USER_ID } from '../db/db';
import { withTx } from '../db/with-tx';
import { AuditService } from './audit.service';

const db = testDatabase();
const audit = new AuditService();

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

/** Reads back the events this test wrote, found by its own request id. */
const eventsFor = (requestId: string) =>
  db
    .selectFrom('audit.event_log')
    .selectAll()
    .where('request_id', '=', requestId)
    .orderBy('event_id')
    .execute();

describe('AuditService.record', () => {
  it('writes the event and fills the category from the dictionary', async () => {
    // The category is not a caller's choice: `fk_event_type_category` is a composite key on
    // (event_type, category), so a wrong category is a foreign-key error at write time. The
    // service reads it from `audit.dict_event_type` so the caller cannot get it wrong.
    const requestId = uniqueId('audit-category');
    await withTx(db, (tx) =>
      audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId },
        eventType: 'RECORD_CREATED',
        objectTable: 'customer.customer',
        objectId: 'c-1',
        after: { name: 'Harbour Lane Capital' },
      }),
    );

    const [event] = await eventsFor(requestId);
    expect(event?.category).toBe('DATA_CHANGE');
    expect(event?.event_type).toBe('RECORD_CREATED');
    expect(event?.outcome).toBe('SUCCESS');
    expect(event?.actor_user_id).toBe(DEV_OPERATOR_ID);
    expect(event?.object_table).toBe('customer.customer');
  });

  it('refuses an event type the dictionary does not have, naming it', async () => {
    // Without this, an INSERT ... SELECT over an empty dictionary row inserts nothing and the
    // call looks successful — and then a deferred trigger refuses the whole transaction with a
    // message about a missing audit event, far from the typo that caused it.
    const requestId = uniqueId('audit-unknown');
    await expect(
      withTx(db, (tx) =>
        audit.record(tx, {
          actor: { userId: DEV_OPERATOR_ID, requestId },
          eventType: 'DEPOSIT_INVENTED',
          objectTable: 'raw.raw_message',
          objectId: '1',
        }),
      ),
    ).rejects.toThrow(/DEPOSIT_INVENTED/);

    expect(await eventsFor(requestId)).toHaveLength(0);
  });

  it('masks account numbers in the data it stores', async () => {
    const requestId = uniqueId('audit-mask');
    await withTx(db, (tx) =>
      audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId },
        eventType: 'RECORD_CREATED',
        objectTable: 'customer.whitelist_entry',
        objectId: 'w-1',
        after: { account_fields: { bsb: '062000', account_number: '10482231' } },
      }),
    );

    const [event] = await eventsFor(requestId);
    expect(event?.after_data).toEqual({
      account_fields: { bsb: '****2000', account_number: '****2231' },
    });
  });

  it('records the event in the same transaction id as the change it describes', async () => {
    // Every deferred trigger in the schema looks for its audit event by `txid = txid_current()`.
    // An event written on another connection, or after the commit, satisfies none of them.
    const requestId = uniqueId('audit-txid');
    const txid = await withTx(db, async (tx) => {
      await audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId },
        eventType: 'RECORD_CREATED',
        objectTable: 'customer.customer',
        objectId: 'c-2',
        after: { name: 'x' },
      });
      const row = await sql<{ txid: string }>`select txid_current()::text as txid`
        .execute(tx)
        .then((r) => r.rows[0]);
      return row?.txid;
    });

    const [event] = await eventsFor(requestId);
    expect(String(event?.txid)).toBe(txid);
  });

  it('lets the database refuse a human-only event recorded for the SYSTEM user', async () => {
    // `audit.check_actor` guards this, and the service must not work around it: an automatic
    // process claiming to be a human manual entry would make the audit trail a lie.
    const requestId = uniqueId('audit-human-only');
    await expect(
      withTx(db, (tx) =>
        audit.record(tx, {
          actor: { userId: SYSTEM_USER_ID, requestId },
          eventType: 'DEPOSIT_MANUAL_ENTERED',
          objectTable: 'raw.raw_message',
          objectId: '1',
        }),
      ),
    ).rejects.toThrow(/human/);
  });

  it('chains each event to the one before it', async () => {
    // `audit.chain_event` sets prev_hash from the chain head. Two events written in sequence
    // must link, or `audit.verify_chain` reports tampering on an untampered log.
    const requestId = uniqueId('audit-chain');
    await withTx(db, async (tx) => {
      for (const id of ['c-3', 'c-4']) {
        await audit.record(tx, {
          actor: { userId: DEV_OPERATOR_ID, requestId },
          eventType: 'RECORD_CREATED',
          objectTable: 'customer.customer',
          objectId: id,
          after: { name: id },
        });
      }
    });

    const events = await eventsFor(requestId);
    expect(events).toHaveLength(2);
    expect(events[1]?.prev_hash).toEqual(events[0]?.row_hash);
    expect(Number(events[1]?.event_id)).toBe(Number(events[0]?.event_id) + 1);
  });

  it('carries the session, client address and user agent when they are known', async () => {
    const requestId = uniqueId('audit-context');
    const sessionId = await openTestSession();
    await withTx(db, (tx) =>
      audit.record(tx, {
        actor: {
          userId: DEV_OPERATOR_ID,
          requestId,
          sessionId,
          clientIp: '203.0.113.7',
          userAgent: 'probe/1.0',
        },
        eventType: 'SENSITIVE_VIEWED',
        objectTable: 'customer.whitelist_entry',
        objectId: 'w-2',
      }),
    );

    const [event] = await eventsFor(requestId);
    expect(event?.session_id).toBe(sessionId);
    expect(event?.client_ip).toBe('203.0.113.7');
    expect(event?.user_agent).toBe('probe/1.0');
    // SENSITIVE_VIEWED is DATA_VIEW, and ck_event_session requires a session for that
    // category — proof that the optional fields reach the row rather than being dropped.
    expect(event?.category).toBe('DATA_VIEW');
  });

  it('records a failed login, which has no actor but names the attempted username', async () => {
    // `ck_event_actor` allows a null actor only for LOGIN_FAILED, and only with a username.
    const requestId = uniqueId('audit-login-failed');
    await withTx(db, (tx) =>
      audit.record(tx, {
        actor: { userId: null, requestId, attemptedUsername: 'lena', clientIp: '203.0.113.9' },
        eventType: 'LOGIN_FAILED',
        outcome: 'DENIED',
      }),
    );

    const [event] = await eventsFor(requestId);
    expect(event?.actor_user_id).toBeNull();
    expect(event?.attempted_username).toBe('lena');
    expect(event?.outcome).toBe('DENIED');
  });

  it('defaults detail to an empty object rather than null, which the column forbids', async () => {
    const requestId = uniqueId('audit-detail');
    await withTx(db, (tx) =>
      audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId },
        eventType: 'MATCH_RUN',
      }),
    );

    const [event] = await eventsFor(requestId);
    expect(event?.detail).toEqual({});
    expect(event?.object_table).toBeNull();
  });
});
