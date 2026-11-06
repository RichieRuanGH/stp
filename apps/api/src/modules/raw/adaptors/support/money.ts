/**
 * How many digits after the decimal point a currency's smallest unit is. A channel that sends
 * "minor units" (cents) needs this to say what the amount is. Only currencies a channel has
 * actually sent are listed: guessing an exponent would credit a customer ten or a hundred times
 * the wrong amount, so an unlisted currency is refused instead.
 */
const MINOR_UNIT_DIGITS: Readonly<Record<string, number>> = { AUD: 2 };

/**
 * Converts an amount in a currency's smallest unit to a decimal string, or null if it is not a
 * positive whole number of a known currency.
 *
 * String arithmetic only: `numeric(38,18)` outgrows a float, and a rounding error here would be
 * in the amount credited. A number above `Number.MAX_SAFE_INTEGER` has already lost digits by
 * the time it arrives, so it is refused; a digit string of any length is exact.
 */
export function minorUnitsToDecimal(amount: unknown, currency: string): string | null {
  const digits = MINOR_UNIT_DIGITS[currency.trim().toUpperCase()];
  if (digits === undefined) return null;

  let whole: string;
  if (typeof amount === 'number') {
    if (!Number.isSafeInteger(amount) || amount <= 0) return null;
    whole = String(amount);
  } else if (typeof amount === 'string') {
    whole = amount.trim();
    if (!/^[1-9][0-9]*$/.test(whole)) return null;
  } else {
    return null;
  }

  if (digits === 0) return whole;
  const padded = whole.padStart(digits + 1, '0');
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}
