/**
 * Comparing amounts without turning them into numbers.
 *
 * Amounts are decimal strings with up to 18 places. A float cannot tell 100.000000000000000001
 * from 100, so the entry page's "is this more than the customer can withdraw" would let through
 * exactly the amount the server then refuses. Everything is held as an integer scaled by 10^18.
 */
const SCALE = 18;
const FACTOR = 10n ** BigInt(SCALE);
const PLAIN_DECIMAL = /^-?\d+(\.\d{1,18})?$/;

/** Whether the text is a plain decimal this module can compare. */
export const isPlainDecimal = (value: string): boolean => PLAIN_DECIMAL.test(value);

function scaled(value: string): bigint {
  if (!PLAIN_DECIMAL.test(value)) throw new Error(`not a plain decimal: ${JSON.stringify(value)}`);
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const n = BigInt(whole) * FACTOR + BigInt(fraction.padEnd(SCALE, '0'));
  return negative ? -n : n;
}

export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const x = scaled(a);
  const y = scaled(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
