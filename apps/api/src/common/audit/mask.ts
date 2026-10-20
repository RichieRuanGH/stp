/**
 * Hides account numbers, addresses and secrets in data that is about to be stored or logged.
 *
 * The guide, section 11: "Mask account numbers and addresses (last 4 characters)", and
 * section 10 says the same for log lines. Audit events carry whole rows in `before_data` and
 * `after_data`, so this is the difference between an audit trail and a copy of the customer
 * book in a table built for export.
 *
 * Masking is by key name, which has a known limit: a key this list does not know is passed
 * through. The list therefore covers the fields the schema actually defines
 * (`customer.account_scheme_field.field_code` plus the crypto columns), and anything whose
 * shape is a third party's choice — a raw provider payload — is hidden wholesale instead,
 * since no key list can find an account number inside a structure nobody has seen yet.
 */

/** Keys whose last four characters may be kept: enough to recognise, not enough to reuse. */
const PARTIAL = new Set([
  // customer.account_scheme_field.field_code, every seeded format
  'account_number',
  'accountnumber',
  'sender_account_number',
  'senderaccountnumber',
  'bsb',
  'sort_code',
  'sortcode',
  'routing_number',
  'routingnumber',
  'iban',
  'bic',
  // stp.deposit_transaction and customer.whitelist_entry crypto columns
  'address',
  'sender_address',
  'senderaddress',
  'receiving_address',
  'receivingaddress',
  'receiving_account',
  'receivingaccount',
  'tx_hash',
  'txhash',
  'memo_tag',
  'memotag',
  'tag',
  'email',
]);

/** Keys hidden completely. A secret's tail is still part of the secret. */
const FULL = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'token',
  'token_hash',
  'tokenhash',
  'secret',
  'pepper',
  'otp',
  'totp',
  'totp_secret',
  'totpsecret',
  'password_enc',
  'passwordenc',
  'totp_secret_enc',
  'totpsecretenc',
  'api_key',
  'apikey',
  'authorization',
  'cookie',
  // The provider's payload: its field names are not ours to predict.
  'payload',
  'payload_text',
  'payloadtext',
]);

const HIDDEN = '****';

/** Keeps the last four characters when there are more than four to keep. */
function partial(value: unknown): string {
  if (typeof value !== 'string') return HIDDEN;
  // Four characters or fewer would be the whole value with decoration around it.
  return value.length > 4 ? `${HIDDEN}${value.slice(-4)}` : HIDDEN;
}

/**
 * Returns a copy with sensitive values replaced. The input is never modified, because callers
 * audit a row and then return that same row to the operator.
 */
export function mask<T>(value: T): T {
  return maskUnknown(value) as T;
}

function maskUnknown(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(maskUnknown);
  if (value instanceof Date) return value;

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const k = key.toLowerCase();
    if (FULL.has(k)) {
      out[key] = HIDDEN;
    } else if (PARTIAL.has(k)) {
      // `null` means "not set", which is not a secret and is worth keeping legible.
      out[key] = child === null ? null : partial(child);
    } else {
      out[key] = maskUnknown(child);
    }
  }
  return out;
}
