import type { HttpOptions } from './auth';
import type { AccountEvent, AccountEventsQuery, AccountEventsResult, CallRecord } from './client';

/**
 * `GET accountEvents`: the deposit and withdrawal events Integral holds for one customer legal
 * entity (and, if asked, one currency). Read-only. Kept in its own file so the call, its paging and
 * its decimal handling can be read, and reused, without the rest of the client.
 *
 * What it relies on (Integral's account management API, checked against UAT on 2026-11-12):
 *   - `providerOrg`, `cptyOrg` and `cptyLe` are required; `currency` is optional and, left out,
 *     the answer holds every currency. The repo's API guide says `currency` is required: it is not.
 *   - `fromDate` / `toDate` are `yyyy-MM-dd`, inclusive; `skipCount` and `limit` (1 to 1000) page.
 *   - The answer is `{ events, skipCount, limit, totalCount, hasMore }`; an event has `eventType`
 *     (`Deposit` / `Withdraw`), `transactionId`, `ticket`, `externalTransactionId`, `notes`, `user`,
 *     `createdDate` (UTC), `amount`, `balance` and `currency`.
 *   - A validation failure is HTTP 400 `{ "message": "<CODE>" }`; no session is HTTP 401.
 *   - `amount` and `balance` are JSON NUMBERS (`500000.0`). They are quoted in the raw text before
 *     it is parsed, so no figure ever passes through a float.
 */
export const ACCOUNT_EVENTS_PATH = '/fxiapi/account/v1/accountEvents';

/** Integral's largest page. */
const PAGE_LIMIT = 1000;
/** A runaway guard: an answer that says `hasMore` for ever is a failure, not a loop. */
export const MAX_PAGES = 100;

/** What the call needs from the client's session: a token, and a way to drop one Integral refused. */
export interface EventsSession {
  authorization(): Promise<string>;
  invalidate(): void;
}

/** Plain decimals only. Anything else (an exponent, `NaN`) fails the call rather than being guessed. */
const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * Wraps the number after `"amount":` and `"balance":` in quotes. The pattern needs the closing
 * quote right after the name, so a note that merely CONTAINS the text `"amount": 5` (its quotes are
 * escaped inside a JSON string) is left alone.
 */
function quoteDecimals(text: string): string {
  return text.replace(/("(?:amount|balance)"\s*:\s*)(-?[0-9][0-9.eE+-]*)/g, '$1"$2"');
}

export async function fetchAccountEvents(
  session: EventsSession,
  http: HttpOptions,
  query: AccountEventsQuery,
  now: () => number = Date.now,
): Promise<AccountEventsResult> {
  let authorization: string;
  try {
    authorization = await session.authorization();
  } catch (e) {
    return { ok: false, reason: describe(e) };
  }

  const events: AccountEvent[] = [];
  let skipCount = 0;
  let evidence: CallRecord | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const params: Record<string, string> = {
      providerOrg: query.ledger.provider,
      cptyOrg: query.ledger.cptyOrg,
      cptyLe: query.ledger.cptyAccount,
    };
    if (query.currency) params['currency'] = query.currency;
    if (query.fromDate) params['fromDate'] = query.fromDate;
    if (query.toDate) params['toDate'] = query.toDate;
    params['skipCount'] = String(skipCount);
    params['limit'] = String(PAGE_LIMIT);

    const calledAt = new Date(now());
    const started = Date.now();
    let status: number;
    let text: string;
    try {
      const response = await http.fetch(
        `${http.baseUrl}${ACCOUNT_EVENTS_PATH}?${new URLSearchParams(params).toString()}`,
        {
          headers: { authorization, accept: 'application/json' },
          signal: AbortSignal.timeout(http.timeoutMs),
        },
      );
      status = response.status;
      text = await response.text();
    } catch (e) {
      return { ok: false, reason: `no answer: ${describe(e)}` };
    }

    if (status === 401) {
      session.invalidate();
      return { ok: false, reason: 'HTTP 401: the session is not accepted' };
    }
    if (status < 200 || status >= 300) {
      return { ok: false, reason: refusalReason(status, text) };
    }

    let body: unknown;
    try {
      body = JSON.parse(quoteDecimals(text));
    } catch {
      return { ok: false, reason: 'events answer is not JSON' };
    }
    const record = asRecord(body);
    const rows = record && Array.isArray(record['events']) ? (record['events'] as unknown[]) : null;
    if (!record || !rows) return { ok: false, reason: 'events answer has no events list' };

    for (const row of rows) {
      const parsed = readEvent(row);
      if (typeof parsed === 'string') return { ok: false, reason: parsed };
      events.push(parsed);
    }

    evidence = {
      kind: 'QUERY',
      endpoint: ACCOUNT_EVENTS_PATH,
      request: { ...params },
      response: body,
      httpStatus: status,
      result: 'SUCCESS',
      error: null,
      calledAt,
      durationMs: Date.now() - started,
    };

    if (record['hasMore'] !== true) return { ok: true, events, evidence };
    if (rows.length === 0) return { ok: false, reason: 'events answer says hasMore with no events' };
    skipCount += rows.length;
  }
  return { ok: false, reason: `more than ${MAX_PAGES} pages of events: stopped` };
}

/** One event, or the reason it cannot be read (a whole call fails on one unreadable event). */
function readEvent(row: unknown): AccountEvent | string {
  const e = asRecord(row);
  if (!e) return 'an event is not an object';
  const transactionId = text(e['transactionId']);
  if (!transactionId) return 'an event has no transactionId';
  const eventType = e['eventType'];
  if (eventType !== 'Deposit' && eventType !== 'Withdraw') {
    return `event ${transactionId} has an unknown eventType ${JSON.stringify(eventType)}`;
  }
  const amount = e['amount'];
  if (typeof amount !== 'string' || !PLAIN_DECIMAL.test(amount)) {
    return `event ${transactionId} has an amount that is not a plain decimal`;
  }
  const balance = e['balance'];
  if (typeof balance !== 'string' || !PLAIN_DECIMAL.test(balance)) {
    return `event ${transactionId} has a balance that is not a plain decimal`;
  }
  const createdDate = new Date(String(e['createdDate']));
  if (Number.isNaN(createdDate.getTime())) return `event ${transactionId} has no usable createdDate`;
  const currency = text(e['currency']);
  if (!currency) return `event ${transactionId} has no currency`;
  return {
    eventType,
    transactionId,
    ticket: text(e['ticket']),
    externalTransactionId: text(e['externalTransactionId']),
    notes: text(e['notes']),
    user: text(e['user']),
    createdDate,
    amount,
    balance,
    currency,
  };
}

/** A non-empty string or finite number as a string; null otherwise (including JSON null). */
function text(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** HTTP 400 carries `{ "message": "INVALID_TRADING_PARTY" }`; the code is kept in the reason. */
function refusalReason(status: number, body: string): string {
  try {
    const message = asRecord(JSON.parse(body))?.['message'];
    if (typeof message === 'string' && message !== '') {
      return `refused (HTTP ${status}): ${message.slice(0, 120)}`;
    }
  } catch {
    // Not JSON.
  }
  return `refused (HTTP ${status})`;
}

function describe(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}
