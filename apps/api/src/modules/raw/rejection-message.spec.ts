import { operatorMessageOf, recordedRejection } from './rejection-message';

/** A `pg` error for a violated constraint: it carries `constraint`, and PostgreSQL's wording. */
const constraintViolation = () =>
  Object.assign(
    new Error(
      'new row for relation "deposit_transaction" violates check constraint "ck_txn_crypto_fields"',
    ),
    { code: '23514', constraint: 'ck_txn_crypto_fields' },
  );

/** A RAISE from one of our own functions: readable wording, and no `constraint`. */
const ourOwnRaise = () =>
  Object.assign(new Error('Account number is not valid (4 to 34 letters or digits)'), {
    code: '23514',
  });

describe('what an operator is told about a refused entry', () => {
  it('passes on the wording of our own database functions, which was written for them', () => {
    expect(operatorMessageOf(recordedRejection(ourOwnRaise()))).toBe(
      'Account number is not valid (4 to 34 letters or digits)',
    );
  });

  it('never shows PostgreSQL wording, which names tables and constraints', () => {
    const shown = operatorMessageOf(recordedRejection(constraintViolation()));
    expect(shown).not.toMatch(/relation|constraint|violates|ck_txn/i);
  });

  it('keeps the original for the developer who fixes it, naming the constraint', () => {
    // `raw.adaptor_error.error_message` holds this; the operator never sees it.
    expect(recordedRejection(constraintViolation())).toMatch(/ck_txn_crypto_fields/);
  });

  it('gives a replay, which only has the stored text, the same answer as the first time', () => {
    // The first answer is built from the error, the replay from what was stored: one rule.
    const stored = recordedRejection(constraintViolation());
    expect(operatorMessageOf(stored)).toBe(
      operatorMessageOf(recordedRejection(constraintViolation())),
    );
  });
});
