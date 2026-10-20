import { screen } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import type { FakeRoute } from './fake-api';

/**
 * Whitelist entries as `GET /api/v1/whitelist` returns them (account numbers and addresses already
 * masked), for the tests of the manual entry page, whose sender account is chosen from the
 * whitelist rather than typed.
 */
export const BANK_ENTRY = {
  entryId: '0199a0b0-0000-7000-8000-00000000e001',
  customerId: 'c-1',
  customerName: 'Harbour Lane Capital',
  entryType: 'FIAT_ACCOUNT',
  label: 'CBA operating',
  currency: 'AUD',
  accountName: 'Harbour Lane Capital Pty',
  institutionCode: '062000',
  accountNumber: '****2231',
  address: null,
  network: null,
  memoTag: null,
  note: null,
  status: 'ACTIVE',
} as const;

export const CRYPTO_ENTRY = {
  entryId: '0199a0b0-0000-7000-8000-00000000e002',
  customerId: 'c-1',
  customerName: 'Harbour Lane Capital',
  entryType: 'CRYPTO_ADDRESS',
  label: 'Treasury USDT',
  currency: 'USDT_TRX',
  accountName: null,
  institutionCode: null,
  accountNumber: null,
  address: '****9xYz',
  network: 'TRON',
  memoTag: null,
  note: null,
  status: 'ACTIVE',
} as const;

type Entry = typeof BANK_ENTRY | typeof CRYPTO_ENTRY;

/** The API routes the account picker reads: the entries, the filter values and the customers. */
export function pickerRoutes(entry: Entry = BANK_ENTRY): Record<string, FakeRoute> {
  return {
    'GET /api/v1/whitelist': { body: { rows: [entry], total: 1 } },
    'GET /api/v1/whitelist/facets': {
      body: {
        currencies: [entry.currency],
        networks: entry.network ? [entry.network] : [],
        institutionCodes: entry.institutionCode ? [entry.institutionCode] : [],
      },
    },
    'GET /api/v1/customers': {
      body: {
        rows: [
          {
            customerId: entry.customerId,
            name: entry.customerName,
            ledgerProvider: 'INTDIGI11',
            ledgerCptyOrg: 'ROOROO',
            ledgerCptyAccount: 'ROOROO',
            status: 'ACTIVE',
            note: null,
          },
        ],
        total: 1,
      },
    },
  };
}

/** Chooses the sender account in the picker, as an operator would. */
export async function chooseSender(
  user: ReturnType<typeof userEvent.setup>,
  entry: Entry = BANK_ENTRY,
): Promise<void> {
  await screen.findByRole('option', { name: new RegExp(entry.label) });
  await user.selectOptions(screen.getByLabelText(/Sender account/), entry.entryId);
}
