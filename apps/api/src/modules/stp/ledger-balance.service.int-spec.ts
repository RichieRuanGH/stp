import type { AccountBalancesResult, Ledger, RooRooExClient } from '@stp/rooroo-ex-client';
import {
  closeTestDatabase,
  createTestCustomer,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { LedgerBalanceService } from './ledger-balance.service';

const db = testDatabase();

/** Integral answers for one organisation with two of its accounts, whatever is asked. */
function clientWith(accounts: string[]): { client: RooRooExClient; asked: string[] } {
  const asked: string[] = [];
  const client = {
    async accountBalances(provider: string, cptyOrg: string): Promise<AccountBalancesResult> {
      asked.push(cptyOrg);
      return {
        ok: true,
        asOf: new Date(),
        accounts: accounts.map((cptyAccount) => ({
          ledger: { provider, cptyOrg, cptyAccount },
          balances: [{ currency: 'ETH', balance: '5', available: '5' }],
        })),
      };
    },
  } as unknown as RooRooExClient;
  return { client, asked };
}

async function balanceRows(ledger: Ledger) {
  return db
    .selectFrom('stp.ledger_balance')
    .selectAll()
    .where('ledger_cpty_org', '=', ledger.cptyOrg)
    .where('ledger_cpty_account', '=', ledger.cptyAccount)
    .execute();
}

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

describe('LedgerBalanceService.refreshFor', () => {
  it('stores balances only for the named accounts under an organisation and ignores the others', async () => {
    const org = uniqueId('ORG');
    const named = (
      await createTestCustomer({ ledger: { provider: 'P', cptyOrg: org, cptyAccount: 'LE1' } })
    ).ledger as Ledger;
    const other = (
      await createTestCustomer({ ledger: { provider: 'P', cptyOrg: org, cptyAccount: 'LE2' } })
    ).ledger as Ledger;
    const { client, asked } = clientWith(['LE1', 'LE2']);
    const service = new LedgerBalanceService(db, client);

    const summary = await service.refreshFor([named]);

    expect(asked).toEqual([org]);
    expect(summary).toMatchObject({ organisations: 1, accounts: 1, balances: 1 });
    expect(await balanceRows(named)).toHaveLength(1);
    expect(await balanceRows(other)).toHaveLength(0);
  });
});
