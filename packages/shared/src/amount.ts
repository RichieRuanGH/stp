/**
 * What counts as a valid amount, defined once for the API and the console.
 *
 * `CLAUDE.md`: "Amounts are strings in JSON and `Decimal` in code: never floats, never
 * rounded." The column is `numeric(38,18)`, so:
 *   - up to 20 integer digits, no leading zeros (a leading zero reads as a typo or a
 *     truncated paste, and silently accepting it hides both)
 *   - up to 18 decimal places, which is the column's scale
 *   - no sign, no exponent, no separators
 *
 * Scientific notation and thousands separators are REJECTED rather than interpreted: "1e3" is
 * only unambiguous once you have decided to parse it as a float, and "1,000" means a thousand
 * in English and one in several other conventions. Guessing either one wrong books the wrong
 * amount.
 *
 * This lives in `packages/shared` rather than in each app because the two definitions drifting
 * apart is a real failure mode in this repo: the console's `SWIFT_ACCOUNT` pattern had already
 * drifted from the database's, and the form accepted account numbers the column refused. A
 * form that accepts an amount the API rejects would do the same to an operator's deposit.
 */
export const AMOUNT_PATTERN = /^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/;

/** True when `value` is a decimal string the `numeric(38,18)` columns accept. */
export function isValidAmount(value: string): boolean {
  return AMOUNT_PATTERN.test(value);
}

/**
 * True when `value` is a valid amount above zero.
 *
 * Checked by looking for a non-zero digit rather than by comparing numbers: `Number('0.' +
 * '0'.repeat(17) + '1')` is fine today but the moment a 30-digit amount arrives, a numeric
 * comparison starts rounding. The pattern has already established the shape, so a single
 * non-zero digit anywhere means the value is above zero.
 */
export function isPositiveAmount(value: string): boolean {
  return isValidAmount(value) && /[1-9]/.test(value);
}
