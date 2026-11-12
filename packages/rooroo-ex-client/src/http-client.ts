import {
  IntegralSession,
  SignInError,
  type Credentials,
  type HttpOptions,
  type TokenStore,
} from './auth';
import { fetchAccountEvents } from './account-events';
import { EXTERNAL_TRANSACTION_ID, integralTicket } from './client';
import type {
  AccountBalances,
  AccountEventsQuery,
  AccountEventsResult,
  CustomerOrgsResult,
  AccountBalancesResult,
  CurrencyBalance,
  NewExternalId,
  CallRecord,
  ConfirmedTransfer,
  RooRooExClient,
  TransferHooks,
  TransferRequest,
  TransferResult,
} from './client';
import type { OtpProvider } from './totp';

export interface HttpClientOptions {
  /** Integral's base URL, e.g. `https://uat.fxinside.net/fxi`. No trailing slash. */
  readonly baseUrl: string;
  readonly credentials: Credentials;
  readonly otp: OtpProvider;
  /** Per-call timeout. Default 10 s. */
  readonly timeoutMs?: number;
  /** Where the session token is kept between calls (sealed, by the caller). None = memory only. */
  readonly tokenStore?: TokenStore;
  /** Injected for tests; the global `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

const PATHS = {
  newTxId: '/fxiapi/account/getNewExternalTxId',
  deposit: '/fxiapi/account/depositAmount',
  withdraw: '/fxiapi/account/withdrawAmount',
  orgBalances: '/fxiapi/account/v1/cptyOrgAccountCcyBalances',
  allBalances: '/fxiapi/account/v1/counterparties/balances',
} as const;

/**
 * The real client, over Integral's HTTP API.
 *
 * What it relies on comes from the saved responses in the UAT Postman collection (2026-10-13):
 *   - Integral reports a refused transfer with HTTP 200 and `status: "ERROR"` plus an `errorCode`,
 *     not with an HTTP error. Success is `status: "OK"` with `errorCode: null`.
 *   - A successful transfer answers in the same call with the currency, the new balance and
 *     Integral's own `transactionId`. That answer is the confirmation: there is no second call.
 *   - The answer does not echo the amount or the ticket, so neither is verified here.
 *
 * What is still not known is handled conservatively, never optimistically — see
 * `docs/integrations/rooroo-ex.md` §9:
 *   - an `ERROR` that is not a validation error, a 2xx that is not a JSON object, a 5xx or no
 *     answer at all: the transfer may have been applied, so the outcome is UNKNOWN and nothing is
 *     resent;
 *   - an `OK` without a `transactionId`: accepted but unconfirmed, never resent.
 */
export class HttpRooRooExClient implements RooRooExClient {
  private readonly session: IntegralSession;
  private readonly http: HttpOptions;
  private readonly now: () => number;

  constructor(private readonly options: HttpClientOptions) {
    this.http = {
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs ?? 10_000,
      fetch: options.fetch ?? fetch,
    };
    this.now = options.now ?? Date.now;
    this.session = new IntegralSession(
      options.credentials,
      options.otp,
      this.http,
      this.now,
      options.tokenStore ?? null,
    );
  }

  /**
   * Signs in for real, with the saved account and an OTP, and reports whether it worked. Moves
   * no money. A new sign-in is made even when a token is held, so a success proves the account,
   * the password and the authenticator seed as they are saved now — and the new token replaces
   * the old one in the store. Not part of `RooRooExClient`: it is for the page that sets the
   * connection up, not for anything that credits.
   */
  async checkLogin(): Promise<
    | { readonly ok: true; readonly expiresAt: Date }
    | { readonly ok: false; readonly reason: string }
  > {
    try {
      const { expiresAt } = await this.session.signInFresh();
      return { ok: true, expiresAt };
    } catch (e) {
      return { ok: false, reason: describe(e) };
    }
  }

  deposit(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.transfer('deposit', request, hooks);
  }

  withdraw(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.transfer('withdraw', request, hooks);
  }

  private async transfer(
    kind: 'deposit' | 'withdraw',
    request: TransferRequest,
    hooks?: TransferHooks,
  ): Promise<TransferResult> {
    const calls: CallRecord[] = [];

    // A name Integral might read differently is refused here, before anything is sent.
    if (
      request.externalTransactionId !== undefined &&
      !EXTERNAL_TRANSACTION_ID.test(request.externalTransactionId)
    ) {
      return {
        outcome: 'NOT_SENT',
        externalTransactionId: null,
        calls,
        reason:
          'the transaction number cannot be used as an external transaction id: use letters, digits, underscore, dot or hyphen, up to 64',
      };
    }

    // Everything before the transfer is sent: nothing has moved if any of it fails.
    let authorization: string;
    let externalTransactionId: string;
    let otp: string;
    try {
      authorization = await this.session.authorization();
      // Named by the caller, or asked of Integral when it was not.
      externalTransactionId =
        request.externalTransactionId ?? (await this.fetchExternalTransactionId(authorization));
    } catch (e) {
      return { outcome: 'NOT_SENT', externalTransactionId: null, calls, reason: describe(e) };
    }

    // The caller records the attempt; if that fails, nothing is sent.
    await hooks?.beforeSend?.(externalTransactionId);

    try {
      otp = await this.options.otp.next();
    } catch (e) {
      return { outcome: 'NOT_SENT', externalTransactionId, calls, reason: describe(e) };
    }

    const { provider, cptyOrg, cptyAccount } = request.ledger;
    const recorded = {
      provider,
      cptyOrg,
      cptyAccount,
      ccy: request.currency,
      amount: request.amount,
      notes: request.notes ?? '',
      ticket: integralTicket(request.reference),
      externalTransactionId,
    };
    const path = PATHS[kind];
    const sent = await this.call(path, 'POST', authorization, {
      ...recorded,
      // The login password as it is, as in the collection's request. It is never recorded: the
      // call record carries `recorded`, which has neither this nor the OTP.
      pword: this.options.credentials.password,
      otp,
    });
    if (sent.status === 401) this.session.invalidate();

    const answer = readTransferAnswer(sent, request);
    calls.push({
      kind: 'TRANSFER',
      endpoint: path,
      request: recorded,
      response: sent.body,
      httpStatus: sent.status,
      result: answer.result,
      error: answer.result === 'SUCCESS' ? null : answer.reason,
      calledAt: sent.calledAt,
      durationMs: sent.durationMs,
    });

    switch (answer.kind) {
      case 'CONFIRMED':
        return { outcome: 'CONFIRMED', externalTransactionId, calls, confirmed: answer.confirmed };
      case 'UNCONFIRMED':
        return {
          outcome: 'APPLIED_UNCONFIRMED',
          externalTransactionId,
          calls,
          reason: answer.reason,
        };
      case 'REJECTED':
        return { outcome: 'REJECTED', externalTransactionId, calls, reason: answer.reason };
      case 'UNKNOWN':
        return { outcome: 'UNKNOWN', externalTransactionId, calls, reason: answer.reason };
    }
  }

  /**
   * Integral's recommended source of a unique `externalTransactionId`.
   *
   * The collection's description says plain text and its script reads JSON; both are accepted. A
   * plain value is kept as the text it is — a numeric id must not pass through a JSON number.
   */
  async newExternalTransactionId(): Promise<NewExternalId> {
    try {
      return {
        ok: true,
        id: await this.fetchExternalTransactionId(await this.session.authorization()),
      };
    } catch (e) {
      return { ok: false, reason: describe(e) };
    }
  }

  /**
   * `GET cptyOrgAccountCcyBalances?providerOrg=&cptyOrg=` answers `{status:"OK", ccyBalances:[
   * {provider, cptyOrg, cptyAccount, balances:[{currency, balance, holds, available}]}]}` with
   * the figures as text (`"304,646.38"`), from the customer's side. A figure that is not a plain
   * decimal after the commas go is dropped with its currency, never guessed; a refusal is
   * reported as one, and as nothing else.
   */
  async accountBalances(provider: string, cptyOrg: string): Promise<AccountBalancesResult> {
    let authorization: string;
    try {
      authorization = await this.session.authorization();
    } catch (e) {
      return { ok: false, reason: describe(e) };
    }
    const query = new URLSearchParams({ providerOrg: provider, cptyOrg });
    const sent = await this.call(`${PATHS.orgBalances}?${query.toString()}`, 'GET', authorization);
    if (sent.status === 401) this.session.invalidate();
    if (sent.error !== null) return { ok: false, reason: sent.error };
    const body = sent.body;
    const record =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    if (sent.status === null || sent.status < 200 || sent.status >= 300 || record === null) {
      // `sent.status` is null only with `sent.error`, returned above; kept for the type.
      return { ok: false, reason: `balances answer not usable (HTTP ${String(sent.status)})` };
    }
    if (record['status'] !== 'OK') {
      const code = stringField(record, 'errorCode');
      return { ok: false, reason: `Integral refused the balances call${code ? `, ${code}` : ''}` };
    }
    const entries = Array.isArray(record['ccyBalances'])
      ? (record['ccyBalances'] as unknown[])
      : [];
    const accounts: AccountBalances[] = [];
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const account = stringField(e, 'cptyAccount');
      if (!account) continue;
      const balances: CurrencyBalance[] = [];
      for (const b of Array.isArray(e['balances']) ? (e['balances'] as unknown[]) : []) {
        if (b === null || typeof b !== 'object') continue;
        const row = b as Record<string, unknown>;
        const currency = stringField(row, 'currency');
        const balance = decimalField(row, 'balance');
        const available = decimalField(row, 'available');
        if (currency && balance !== null && available !== null) {
          balances.push({ currency, balance, available });
        }
      }
      accounts.push({
        ledger: { provider: stringField(e, 'provider') ?? provider, cptyOrg, cptyAccount: account },
        balances,
      });
    }
    return { ok: true, asOf: sent.calledAt, accounts };
  }

  /**
   * `GET counterparties/balances` answers `{currencyBalances:[{customerOrg, balances:[…]}]}` (no
   * `status` on success in the saved response; an `ERROR` status is a refusal). Only the distinct,
   * non-empty `customerOrg` names are taken.
   */
  async customerOrgs(): Promise<CustomerOrgsResult> {
    let authorization: string;
    try {
      authorization = await this.session.authorization();
    } catch (e) {
      return { ok: false, reason: describe(e) };
    }
    const sent = await this.call(PATHS.allBalances, 'GET', authorization);
    if (sent.status === 401) this.session.invalidate();
    if (sent.error !== null) return { ok: false, reason: sent.error };
    const body = sent.body;
    const record =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    if (sent.status === null || sent.status < 200 || sent.status >= 300 || record === null) {
      return { ok: false, reason: `customer list not usable (HTTP ${String(sent.status)})` };
    }
    if (record['status'] === 'ERROR') {
      const code = stringField(record, 'errorCode');
      return { ok: false, reason: `Integral refused the customer list${code ? `, ${code}` : ''}` };
    }
    if (!Array.isArray(record['currencyBalances'])) {
      return { ok: false, reason: 'customer list has no currencyBalances' };
    }
    const orgs = new Set<string>();
    for (const entry of record['currencyBalances'] as unknown[]) {
      if (entry === null || typeof entry !== 'object') continue;
      const org = stringField(entry as Record<string, unknown>, 'customerOrg');
      if (org) orgs.add(org);
    }
    return { ok: true, orgs: [...orgs] };
  }

  /** `GET accountEvents`, all pages. The call itself lives in `account-events.ts`. */
  accountEvents(query: AccountEventsQuery): Promise<AccountEventsResult> {
    return fetchAccountEvents(this.session, this.http, query, this.now);
  }

  private async fetchExternalTransactionId(authorization: string): Promise<string> {
    const response = await this.http.fetch(`${this.http.baseUrl}${PATHS.newTxId}`, {
      headers: { authorization, accept: '*/*' },
      signal: AbortSignal.timeout(this.http.timeoutMs),
    });
    const id = response.ok ? externalIdFrom((await response.text()).trim()) : null;
    if (!id) throw new Error(`no external transaction id (HTTP ${response.status})`);
    return id;
  }

  private async call(
    path: string,
    method: 'GET' | 'POST',
    authorization: string,
    body?: unknown,
  ): Promise<SentCall> {
    const calledAt = new Date(this.now());
    const started = Date.now();
    try {
      const response = await this.http.fetch(`${this.http.baseUrl}${path}`, {
        method,
        headers: {
          authorization,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.http.timeoutMs),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON; kept as the text it was.
      }
      return {
        status: response.status,
        body: parsed,
        error: null,
        calledAt,
        durationMs: Date.now() - started,
      };
    } catch (e) {
      return {
        status: null,
        body: null,
        error: describe(e),
        calledAt,
        durationMs: Date.now() - started,
      };
    }
  }
}

interface SentCall {
  readonly status: number | null;
  readonly body: unknown;
  readonly error: string | null;
  readonly calledAt: Date;
  readonly durationMs: number;
}

/** What a transfer's answer means, and how the call is logged. */
type TransferAnswer =
  | { kind: 'CONFIRMED'; result: 'SUCCESS'; confirmed: ConfirmedTransfer }
  | { kind: 'UNCONFIRMED'; result: 'SUCCESS'; reason: string }
  | { kind: 'REJECTED'; result: 'FATAL'; reason: string }
  | { kind: 'UNKNOWN'; result: 'RETRYABLE'; reason: string };

/**
 * Integral's `errorCode` family for a request it checked and refused before touching a balance
 * (`Account.ValidationError.Invalid.User.Credentials` is the one seen). Only these are taken as
 * "nothing moved"; any other error code is not known to be safe to retry.
 */
const VALIDATION_ERROR = /^Account\.ValidationError\./;

/**
 * Integral already has this external transaction id. It is not a refusal: either this very credit
 * was booked earlier (a retry after an answer was lost) or the id belongs to another movement. Which
 * one cannot be told from the answer, so it is handled as an unknown outcome — never resent, an
 * operator checks Integral — and not as "nothing moved".
 */
const DUPLICATE_EXTERNAL_ID = 'Account.ValidationError.Duplicate.External.TransactionId';

/**
 * Reads a `depositAmount` / `withdrawAmount` answer.
 *
 * Success is `status: "OK"` — note that `errorCode` is present and null on success, so its mere
 * presence says nothing. A refusal arrives as HTTP 200 with `status: "ERROR"`.
 */
function readTransferAnswer(sent: SentCall, request: TransferRequest): TransferAnswer {
  if (sent.status === null) {
    return { kind: 'UNKNOWN', result: 'RETRYABLE', reason: `no answer: ${sent.error}` };
  }
  if (sent.status >= 500) {
    return {
      kind: 'UNKNOWN',
      result: 'RETRYABLE',
      reason: `HTTP ${sent.status}: outcome unknown`,
    };
  }
  if (sent.status >= 400) {
    return { kind: 'REJECTED', result: 'FATAL', reason: `refused (HTTP ${sent.status})` };
  }

  const body = asRecord(sent.body);
  if (!body) {
    return {
      kind: 'UNKNOWN',
      result: 'RETRYABLE',
      reason: `HTTP ${sent.status} with an answer that is not a JSON object: outcome unknown`,
    };
  }

  const status = typeof body['status'] === 'string' ? body['status'].toUpperCase() : null;
  const errorCode = stringField(body, 'errorCode');

  if (status === 'ERROR') {
    if (errorCode === DUPLICATE_EXTERNAL_ID) {
      return {
        kind: 'UNKNOWN',
        result: 'RETRYABLE',
        reason: `Integral already has this external transaction id (${DUPLICATE_EXTERNAL_ID}): the credit may already be booked, or the id belongs to another movement`,
      };
    }
    if (errorCode && VALIDATION_ERROR.test(errorCode)) {
      return { kind: 'REJECTED', result: 'FATAL', reason: `refused: ${errorCode}` };
    }
    return {
      kind: 'UNKNOWN',
      result: 'RETRYABLE',
      reason: `error ${errorCode ?? '(no code)'}: not known to be a refusal, outcome unknown`,
    };
  }
  if (status !== 'OK') {
    return {
      kind: 'UNKNOWN',
      result: 'RETRYABLE',
      reason: `unexpected status ${JSON.stringify(body['status'])}: outcome unknown`,
    };
  }

  // Accepted. It counts as confirmed only with Integral's own id and the currency it booked.
  const transactionId = stringField(body, 'transactionId');
  const currency = stringField(body, 'ccy');
  if (!transactionId || !currency) {
    return {
      kind: 'UNCONFIRMED',
      result: 'SUCCESS',
      reason: 'Integral answered OK without a transactionId and currency',
    };
  }
  return {
    kind: 'CONFIRMED',
    result: 'SUCCESS',
    confirmed: {
      ledger: request.ledger,
      // The currency Integral booked, so a difference from the one we asked for shows up.
      currency,
      // Integral does not echo the amount. This is what was asked, which Integral accepted.
      amount: request.amount,
      ticket: null,
      // Integral's own id, and the key the credit is stored under. The external transaction id is
      // ours to choose and has no relation to it, so the two are never compared.
      eventId: transactionId,
      balance: decimalField(body, 'balance'),
      available: decimalField(body, 'available'),
      occurredAt: null,
      raw: body,
    },
  };
}

/** The external transaction id in `getNewExternalTxId`'s answer, or null when there is none. */
function externalIdFrom(text: string): string | null {
  if (ID_PATTERN.test(text)) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'string' && ID_PATTERN.test(parsed)) return parsed;
    const record = asRecord(parsed);
    if (record) {
      for (const key of ['externalTxId', 'externalTransactionId', 'txId', 'data']) {
        const v = stringField(record, key);
        if (v && ID_PATTERN.test(v)) return v;
      }
    }
  } catch {
    // Not JSON and not a plain id.
  }
  return null;
}

const ID_PATTERN = /^[\w.-]{1,64}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string or finite number, as a string; null otherwise (including JSON null). */
function stringField(record: Record<string, unknown>, name: string): string | null {
  const v = record[name];
  if (typeof v === 'string' && v !== '') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * A decimal string from a field Integral formats as text (`"115.87111111"`; other endpoints write
 * `"304,646.38"`, so thousands separators are dropped). Null unless the result is a plain decimal:
 * a figure that cannot be read is left out, never guessed. Never goes through a float.
 */
function decimalField(record: Record<string, unknown>, name: string): string | null {
  const raw = stringField(record, name);
  if (!raw) return null;
  const plain = raw.replace(/,/g, '').trim();
  return /^-?\d+(\.\d+)?$/.test(plain) ? plain : null;
}

/** An error's message, without assuming its type. Never includes a secret: none reach here. */
function describe(e: unknown): string {
  if (e instanceof SignInError) return e.message;
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}
