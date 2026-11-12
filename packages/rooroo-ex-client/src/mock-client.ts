import { integralTicket } from './client';
import type {
  AccountBalancesResult,
  AccountEvent,
  AccountEventsResult,
  CustomerOrgsResult,
  NewExternalId,
  CallRecord,
  RooRooExClient,
  TransferHooks,
  TransferRequest,
  TransferResult,
} from './client';

/**
 * What the mock does with every transfer. The answers have the shape of Integral's saved UAT
 * responses.
 *
 * `success`      OK, with a `transactionId`: applied and confirmed
 * `reject`       HTTP 200 with `status: "ERROR"` and a validation errorCode: refused
 * `unknown`      no answer: may or may not have been applied
 * `unconfirmed`  OK, but with no `transactionId`: applied, nothing to confirm it by
 * `mismatch`     OK, but booked in a different currency than the one asked for
 * `not-sent`     sign-in fails before anything is sent
 */
export type MockScenario =
  'success' | 'reject' | 'unknown' | 'unconfirmed' | 'mismatch' | 'not-sent';

export const MOCK_SCENARIOS: readonly MockScenario[] = [
  'success',
  'reject',
  'unknown',
  'unconfirmed',
  'mismatch',
  'not-sent',
];

/**
 * A RooRooEx stand-in with switchable outcomes, for local runs and tests. It follows the real
 * client's contract exactly — the `beforeSend` hook, the call records, no throwing — so code
 * written against it behaves the same against Integral.
 */
export class MockRooRooExClient implements RooRooExClient {
  // Like Integral's, unique across runs: `rooroo_record.rooroo_deposit_id` is UNIQUE, and a test
  // database keeps every record any earlier run wrote. Time-based, then counting up.
  private nextId = Date.now() * 1000;

  /**
   * `events` is what `accountEvents` will answer with (none by default), so a test, or a local run,
   * can make an event "exist" on Integral. It is returned whatever the query asks for.
   */
  constructor(
    private readonly scenario: () => MockScenario = () => 'success',
    private readonly events: () => readonly AccountEvent[] = () => [],
  ) {}

  async newExternalTransactionId(): Promise<NewExternalId> {
    return { ok: true, id: String(this.nextId++) };
  }

  async customerOrgs(): Promise<CustomerOrgsResult> {
    return this.scenario() === 'success'
      ? { ok: true, orgs: [] }
      : { ok: false, reason: 'mock: customer list not available' };
  }

  /** The mock keeps no ledgers: a refresh finds none, or is refused like any other call. */
  async accountBalances(): Promise<AccountBalancesResult> {
    return this.scenario() === 'success'
      ? { ok: true, asOf: new Date(), accounts: [] }
      : { ok: false, reason: 'mock: balances not available' };
  }

  /** Answers with the injected events, or is refused when the scenario is `not-sent` (sign-in fails). */
  async accountEvents(): Promise<AccountEventsResult> {
    if (this.scenario() === 'not-sent') return { ok: false, reason: 'mock: sign-in failed' };
    const events = this.events();
    return {
      ok: true,
      events,
      evidence: {
        kind: 'QUERY',
        endpoint: '/fxiapi/account/v1/accountEvents',
        request: {},
        response: { events: events.length },
        httpStatus: 200,
        result: 'SUCCESS',
        error: null,
        calledAt: new Date(),
        durationMs: 1,
      },
    };
  }

  deposit(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.transfer('/fxiapi/account/depositAmount', request, hooks);
  }

  withdraw(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.transfer('/fxiapi/account/withdrawAmount', request, hooks);
  }

  private async transfer(
    endpoint: string,
    request: TransferRequest,
    hooks?: TransferHooks,
  ): Promise<TransferResult> {
    const scenario = this.scenario();
    if (scenario === 'not-sent') {
      return {
        outcome: 'NOT_SENT',
        externalTransactionId: null,
        calls: [],
        reason: 'mock: sign-in failed',
      };
    }

    const externalTransactionId = request.externalTransactionId ?? String(this.nextId++);
    await hooks?.beforeSend?.(externalTransactionId);

    const sentBody = {
      provider: request.ledger.provider,
      cptyOrg: request.ledger.cptyOrg,
      cptyAccount: request.ledger.cptyAccount,
      ccy: request.currency,
      amount: request.amount,
      notes: request.notes ?? '',
      ticket: integralTicket(request.reference),
      externalTransactionId,
    };
    const call = (
      result: CallRecord['result'],
      httpStatus: number | null,
      response: unknown,
      error: string | null,
    ): CallRecord => ({
      kind: 'TRANSFER',
      endpoint,
      request: sentBody,
      response,
      httpStatus,
      result,
      error,
      calledAt: new Date(),
      durationMs: 1,
    });

    if (scenario === 'reject') {
      const errorCode = 'Account.ValidationError.Invalid.User.Credentials';
      const reason = `refused: ${errorCode}`;
      return {
        outcome: 'REJECTED',
        externalTransactionId,
        reason,
        calls: [call('FATAL', 200, { status: 'ERROR', errorCode, responseTuples: null }, reason)],
      };
    }
    if (scenario === 'unknown') {
      return {
        outcome: 'UNKNOWN',
        externalTransactionId,
        reason: 'mock: no answer',
        calls: [call('RETRYABLE', null, null, 'mock: no answer')],
      };
    }

    // Integral's own id: unrelated to the external one, and as unique across runs.
    const transactionId = String(this.nextId++);
    const booked = scenario === 'mismatch' ? `${request.currency}X` : request.currency;
    const answered = {
      status: 'OK',
      errorCode: null,
      responseTuples: null,
      ccy: booked,
      balance: '100.00',
      available: '100.00',
      transactionId,
    };
    if (scenario === 'unconfirmed') {
      const unconfirmed = { ...answered, ccy: null, transactionId: null };
      return {
        outcome: 'APPLIED_UNCONFIRMED',
        externalTransactionId,
        reason: 'mock: Integral answered OK without a transactionId and currency',
        calls: [call('SUCCESS', 200, unconfirmed, null)],
      };
    }

    return {
      outcome: 'CONFIRMED',
      externalTransactionId,
      calls: [call('SUCCESS', 200, answered, null)],
      confirmed: {
        ledger: request.ledger,
        currency: booked,
        amount: request.amount,
        ticket: null,
        eventId: transactionId,
        balance: answered.balance,
        available: answered.available,
        occurredAt: null,
        raw: answered,
      },
    };
  }
}
