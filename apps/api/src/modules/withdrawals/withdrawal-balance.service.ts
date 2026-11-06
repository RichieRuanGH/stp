import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Ledger, RooRooExClient } from '@stp/rooroo-ex-client';
import { DATABASE, type Database } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.token';
import { storeRefreshedBalances } from '../stp/ledger-balance.repository';
import { reservedByCurrency } from './reserved.repository';
import { withdrawable } from './withdrawal-amounts';

/** One currency of a customer's account, as the entry page shows it. */
export interface CurrencyFigures {
  readonly currency: string;
  readonly roorooBalance: string;
  readonly roorooAvailable: string;
  /** What other withdrawals have already claimed. */
  readonly reserved: string;
  /** `roorooAvailable - reserved`, never below zero. The most an operator may withdraw. */
  readonly withdrawable: string;
  readonly asOf: string;
}

export type BalanceResult =
  | { readonly ok: true; readonly figures: readonly CurrencyFigures[]; readonly asOf: Date }
  | { readonly ok: false; readonly reason: string };

export interface WithdrawalCustomer {
  readonly customerId: string;
  readonly name: string;
  readonly ledger: Ledger;
}

/**
 * Live balances for the withdrawal entry page.
 *
 * Asks RooRooEx about one customer's organisation, keeps only that customer's account, stores it
 * as a refresh, and puts the reserved amount beside it. The reserved amount is read BEFORE the
 * balance: if an order settles between the two reads, it is counted in the reservation and already
 * gone from the balance, which makes the withdrawable figure too small, never too large.
 */
@Injectable()
export class WithdrawalBalanceService {
  private readonly log = new Logger(WithdrawalBalanceService.name);
  private readonly running = new Map<string, Promise<BalanceResult>>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient,
  ) {}

  /** The customer, if a withdrawal can be entered for them. */
  async customer(customerId: string): Promise<WithdrawalCustomer> {
    const row = await this.db
      .selectFrom('customer.customer')
      .select([
        'customer_id',
        'customer_name',
        'status',
        'ledger_provider',
        'ledger_cpty_org',
        'ledger_cpty_account',
      ])
      .where('customer_id', '=', customerId)
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'No such customer.');
    if (row.status !== 'ACTIVE') {
      throw new ApiError(
        422,
        'CUSTOMER_NOT_ACTIVE',
        'Withdrawals can only be entered for an active customer.',
      );
    }
    if (!row.ledger_provider || !row.ledger_cpty_org || !row.ledger_cpty_account) {
      throw new ApiError(
        422,
        'CUSTOMER_HAS_NO_ACCOUNT',
        'This customer has no RooRooEx account to debit.',
      );
    }
    return {
      customerId: row.customer_id,
      name: row.customer_name,
      ledger: {
        provider: row.ledger_provider,
        cptyOrg: row.ledger_cpty_org,
        cptyAccount: row.ledger_cpty_account,
      },
    };
  }

  /** Two refreshes for one customer at once (a double-clicked button) share one call. */
  refresh(customerId: string): Promise<BalanceResult> {
    let pending = this.running.get(customerId);
    if (!pending) {
      pending = this.run(customerId).finally(() => this.running.delete(customerId));
      this.running.set(customerId, pending);
    }
    return pending;
  }

  private async run(customerId: string): Promise<BalanceResult> {
    const { ledger } = await this.customer(customerId);
    const reserved = await reservedByCurrency(this.db, customerId);

    let answer;
    try {
      answer = await this.client.accountBalances(ledger.provider, ledger.cptyOrg);
    } catch (err) {
      // The client is contracted never to throw; if it does, this is still a refusal to proceed.
      this.log.error({ customerId, err }, 'balance read threw');
      return { ok: false, reason: 'the balance read failed' };
    }
    if (!answer.ok) {
      this.log.warn(`balance read failed for ${customerId}: ${answer.reason}`);
      return { ok: false, reason: answer.reason };
    }

    const account = answer.accounts.find((a) => a.ledger.cptyAccount === ledger.cptyAccount);
    const balances = account?.balances ?? [];
    await withTx(this.db, (tx) => storeRefreshedBalances(tx, ledger, balances, answer.asOf));

    return {
      ok: true,
      asOf: answer.asOf,
      figures: balances.map((b) => {
        const held = reserved.get(b.currency) ?? '0';
        return {
          currency: b.currency,
          roorooBalance: b.balance,
          roorooAvailable: b.available,
          reserved: held,
          withdrawable: withdrawable(b.available, held),
          asOf: answer.asOf.toISOString(),
        };
      }),
    };
  }
}
