/**
 * What a manual deposit's transaction ID may look like: letters, digits, underscore, dot and
 * hyphen, up to 64. It is the duplicate key on manual entry AND is sent to RooRooEx as the external
 * transaction ID when the deposit is credited, so it must be something RooRooEx can be given as it
 * is. The API checks the same rule (`ManualDepositDto`).
 */
export const TRANSACTION_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** The prefix of an ID made here rather than by RooRooEx. */
export const RANDOM_ID_PREFIX = 'RooRoo_STP_';

/**
 * A new random ID: `RooRoo_STP_` and twelve upper-case hex digits (48 random bits), e.g.
 * `RooRoo_STP_8F3A1C9D2B7E`. Made in the browser from the platform's secure random source. It
 * cannot be told to be unused, only unlikely to be used: a clash is refused by the API as a
 * duplicate, and the operator generates another.
 */
export function newRandomTransactionId(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${RANDOM_ID_PREFIX}${hex}`;
}
