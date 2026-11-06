/**
 * Decimal arithmetic on strings.
 *
 * Amounts are `numeric(38,18)` in the database and strings everywhere else, because a JavaScript
 * number cannot hold them: a balance and an amount that differ in the eighteenth decimal compare
 * equal as floats. Everything here works on integers scaled by 10^18.
 */

const SCALE = 18;
const FACTOR = 10n ** BigInt(SCALE);
const PLAIN_DECIMAL = /^-?\d+(\.\d{1,18})?$/;

function toScaled(value: string): bigint {
  if (!PLAIN_DECIMAL.test(value)) {
    throw new Error(`not a plain decimal with at most ${SCALE} places: ${JSON.stringify(value)}`);
  }
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const scaled = BigInt(whole) * FACTOR + BigInt(fraction.padEnd(SCALE, '0'));
  return negative ? -scaled : scaled;
}

function fromScaled(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const x = toScaled(a);
  const y = toScaled(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `a - b`. May be negative. */
export function subtractDecimal(a: string, b: string): string {
  return fromScaled(toScaled(a) - toScaled(b));
}

/** The canonical spelling of an amount: no leading `+`, no trailing zeros, no `.0`. */
export function normalizeDecimal(value: string): string {
  return fromScaled(toScaled(value));
}

export function sumDecimals(values: readonly string[]): string {
  return fromScaled(values.reduce((total, v) => total + toScaled(v), 0n));
}

/**
 * What an operator may withdraw: RooRooEx's available balance less what other withdrawals have
 * already claimed. Never below zero.
 */
export function withdrawable(roorooAvailable: string, reserved: string): string {
  const left = subtractDecimal(roorooAvailable, reserved);
  return compareDecimal(left, '0') < 0 ? '0' : left;
}
