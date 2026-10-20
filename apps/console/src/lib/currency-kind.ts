/**
 * Whether a currency code is fiat or crypto, for display.
 *
 * Integral's balances name only a currency code, and the system keeps no reference list of assets
 * (an asset is "exactly as the channel sent it"). So this is a rule, not data: a code that is an
 * ISO 4217 currency is fiat, anything else is crypto. The ISO set is the platform's own
 * (`Intl.supportedValuesOf`), with a fallback list for a runtime that lacks it, and `CNH`
 * (offshore yuan), which is traded as a currency but is not an ISO code.
 */
const FALLBACK = [
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CNY',
  'AUD',
  'CAD',
  'CHF',
  'HKD',
  'SGD',
  'NZD',
  'SEK',
  'NOK',
  'DKK',
  'KRW',
  'INR',
  'THB',
  'MYR',
  'IDR',
  'PHP',
  'TWD',
  'AED',
  'SAR',
  'ZAR',
  'MXN',
  'BRL',
  'TRY',
  'PLN',
];

function isoCodes(): ReadonlySet<string> {
  try {
    const codes = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf?.('currency');
    if (codes && codes.length > 0) return new Set(codes);
  } catch {
    // Not supported here; the fallback list stands in.
  }
  return new Set(FALLBACK);
}

const FIAT = new Set([...isoCodes(), 'CNH']);

export type CurrencyKind = 'FIAT' | 'CRYPTO';

export function currencyKind(code: string): CurrencyKind {
  return FIAT.has(code.trim().toUpperCase()) ? 'FIAT' : 'CRYPTO';
}
