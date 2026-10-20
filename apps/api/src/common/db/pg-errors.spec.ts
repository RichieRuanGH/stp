import { ApiError, mapDbError } from './pg-errors';

/** Shapes a `pg` DatabaseError closely enough for the mapper, which reads four fields. */
const pgError = (fields: {
  code: string;
  constraint?: string;
  message?: string;
  table?: string;
}): Error => Object.assign(new Error(fields.message ?? 'db error'), fields);

describe('mapDbError', () => {
  it('turns a duplicate raw message into a conflict with a stable code', () => {
    // `uq_raw_message_source_event` is the adaptor dedupe key. A webhook retried by the
    // provider hits it, which is normal operation, not a server fault.
    const mapped = mapDbError(
      pgError({ code: '23505', constraint: 'uq_raw_message_source_event' }),
    );
    expect(mapped).toBeInstanceOf(ApiError);
    expect(mapped?.status).toBe(409);
    expect(mapped?.code).toBe('DUPLICATE_RAW_MESSAGE');
  });

  it('maps both manual transaction-ID constraints to one code the console can match on', () => {
    // The console shows one message for a repeated transaction ID. Which index caught it is
    // our business, not the operator's: `uq_txn_channel_provider_txn` catches an exact repeat
    // and `ux_txn_manual_txn_id_ci` catches a repeat in different letter case.
    for (const constraint of ['uq_txn_channel_provider_txn', 'ux_txn_manual_txn_id_ci']) {
      const mapped = mapDbError(pgError({ code: '23505', constraint }));
      expect(mapped?.code).toBe('DUPLICATE_TRANSACTION_ID');
      expect(mapped?.status).toBe(409);
    }
  });

  it('maps an unnamed unique violation to a conflict rather than a 500', () => {
    // A constraint nobody has mapped yet is still a conflict: the client sent something that
    // already exists. Reporting 500 would tell the operator to call support about their own
    // duplicate.
    const mapped = mapDbError(pgError({ code: '23505', constraint: 'uq_something_new' }));
    expect(mapped?.status).toBe(409);
    expect(mapped?.code).toBe('CONFLICT');
  });

  it('maps a check violation to 422, because the input broke a business rule', () => {
    const mapped = mapDbError(pgError({ code: '23514', constraint: 'ck_txn_crypto' }));
    expect(mapped?.status).toBe(422);
    expect(mapped?.code).toBe('BUSINESS_RULE_REFUSED');
  });

  it('maps a trigger raise to 422', () => {
    // Most triggers in this schema raise P0001 with a developer-facing sentence.
    const mapped = mapDbError(
      pgError({ code: 'P0001', message: 'raw message 12 cannot change after it is stored' }),
    );
    expect(mapped?.status).toBe(422);
    expect(mapped?.code).toBe('BUSINESS_RULE_REFUSED');
  });

  it('maps a permission raise to 403, not 422', () => {
    // `raw.check_manual_entry` raises with ERRCODE insufficient_privilege when the user does
    // not hold DEPOSIT_MANUAL_ENTRY. That is a permission answer, and 422 would tell the
    // operator to fix their input when the input was fine.
    const mapped = mapDbError(
      pgError({ code: '42501', message: 'user ... may not enter manual deposits' }),
    );
    expect(mapped?.status).toBe(403);
    expect(mapped?.code).toBe('PERMISSION_DENIED');
  });

  it('maps a foreign-key violation to 422 and names no table', () => {
    const mapped = mapDbError(
      pgError({ code: '23503', constraint: 'fk_raw_message_source', table: 'raw_message' }),
    );
    expect(mapped?.status).toBe(422);
    expect(mapped?.code).toBe('REFERENCE_NOT_FOUND');
  });

  it('maps a serialization failure to 409, since retrying it can succeed', () => {
    expect(mapDbError(pgError({ code: '40001' }))?.status).toBe(409);
    expect(mapDbError(pgError({ code: '40P01' }))?.status).toBe(409);
  });

  it('never puts the database message in the text shown to the operator', () => {
    // Trigger messages carry row ids, constraint names and sometimes column values. The
    // original stays on `cause` for the logs.
    const dbMessage =
      'duplicate key value violates unique constraint "uq_x" DETAIL: Key (iban)=(GB29NWBK60161331926819) already exists.';
    const mapped = mapDbError(pgError({ code: '23505', constraint: 'uq_x', message: dbMessage }));
    expect(mapped?.message).not.toContain('GB29NWBK60161331926819');
    expect(mapped?.message).not.toContain('uq_x');
    expect((mapped?.cause as Error | undefined)?.message).toBe(dbMessage);
  });

  it('returns null for anything that is not a recognised database error', () => {
    // The caller rethrows these, so a programming mistake is not dressed up as a 422.
    expect(mapDbError(new Error('cannot read property of undefined'))).toBeNull();
    expect(mapDbError(pgError({ code: 'not-a-pg-code' }))).toBeNull();
    expect(mapDbError(null)).toBeNull();
    expect(mapDbError('boom')).toBeNull();
  });

  it('keeps the message readable for an operator', () => {
    const mapped = mapDbError(pgError({ code: '23505', constraint: 'ux_txn_manual_txn_id_ci' }));
    expect(mapped?.message).toMatch(/already/i);
    expect(mapped?.message).not.toMatch(/constraint|pg|sql|23505/i);
  });
});
