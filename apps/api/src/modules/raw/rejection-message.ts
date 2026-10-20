/**
 * How a database refusal during conversion is recorded, and how it is told to a person.
 *
 * Two kinds of refusal reach the savepoint in `IntakeService`, and they need different answers:
 *
 *  - A RAISE from one of our own functions, such as `customer.check_account_parts`. Its
 *    sentence was written for operators ("Account number is not valid (4 to 34 letters or digits)") and
 *    is the most useful thing to show them.
 *  - A constraint violation. Its sentence is PostgreSQL's ("new row for relation … violates
 *    check constraint …"): it names tables and constraints, and `pg-errors.ts` rules that such
 *    text never reaches a browser.
 *
 * Only the second carries a `constraint` property, which is what tells them apart — not the
 * wording, which changes with the server's `lc_messages`.
 *
 * The stored text (`raw.adaptor_error.error_message`) keeps the original for whoever fixes it,
 * with the constraint named in a prefix. The prefix is what lets a REPLAY, which only has the
 * stored text, apply the same rule as the first answer.
 */

const CONSTRAINT_PREFIX = '[constraint:';

/**
 * What an operator is told when a value broke a constraint, whose own wording names tables and
 * constraints. Deliberately general: the formats the operator can fix (institution code, account
 * number) are refused by `customer.check_account_parts` with a sentence of its own, so what
 * reaches here is the unexpected remainder.
 */
const CONSTRAINT_REFUSAL =
  'A value in this entry cannot be stored as typed. Check the entry and save again; if it keeps ' +
  'failing, quote the request id to a developer.';

/** The developer-facing record of a refusal, for `raw.adaptor_error.error_message`. */
export function recordedRejection(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const constraint = (e as { constraint?: unknown } | null)?.constraint;
  return typeof constraint === 'string' && constraint !== ''
    ? `${CONSTRAINT_PREFIX}${constraint}] ${message}`
    : message;
}

/** The sentence a person may see, from a recorded reason. */
export function operatorMessageOf(recorded: string): string {
  return recorded.startsWith(CONSTRAINT_PREFIX) ? CONSTRAINT_REFUSAL : recorded;
}
