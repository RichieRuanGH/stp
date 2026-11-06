# Zai webhook channel and channel connector framework: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Receive Zai (pre-live first) deposit webhooks, verify their signature, keep the original bytes, deduplicate replays, and turn each completed deposit into the unified deposit message through a per-channel connector.

**Architecture:** One `ChannelConnector` per channel bundles authentication, event-id extraction and the (pure) `ChannelAdaptor`. A `ConnectorRegistry` is the only registration point; the existing `CHANNEL_ADAPTORS` list becomes derived from it. One shared `POST /api/v1/webhooks/:channel` endpoint (`@Webhook()` = no session, no CSRF header) authenticates, then hands the raw bytes to the existing `IntakeService.receive`. Signing keys come from environment variables behind a `WebhookSecretProvider` interface so a later database-backed provider replaces it without touching connectors.

**Tech Stack:** NestJS 11, Kysely/PostgreSQL, Jest (ts-jest), zod, Node 22 (`crypto`, `fetch`).

**Spec:** `docs/superpowers/specs/2026-10-22-zai-webhook-channel-design.md`

## Global Constraints

Copied from the spec; every task includes these.

- Zai header: `Webhooks-signature: t=<unix seconds>,v=<signature>`; several `v` allowed; any match passes.
- Signed content: `t + "." + <raw request body bytes>`; `HMAC-SHA256(secret)`; base64url **without padding**; compared in constant time (`crypto.timingSafeEqual`, length checked first, never throws).
- Timestamp tolerance default **300 s** (`WEBHOOK_TOLERANCE_SECONDS`, 30–3600).
- Signing key: env `STP_ZAI_WEBHOOK_SECRET` (API sees `ZAI_WEBHOOK_SECRET`), at least 32 ASCII characters. Never logged, never printed, never in git or chat.
- Event id: `<transactions.id>:<transactions.state>`; otherwise `sha256:<hex SHA-256 of the raw body>`.
- Adaptor version string: `zai-1`. Channel code `ZAI`, rail `FIAT`, source address `ZAI_WEBHOOK`.
- Convert only `transactions` with `type = deposit` and `state = successful`; everything else is `IGNORED` (original kept).
- Amount: Zai sends integer **minor units**; convert to a decimal string with string arithmetic only (AUD = 2 decimals). Unknown currency, zero, negative, non-integer, or above `Number.MAX_SAFE_INTEGER` → `PARSE_FAILED`.
- `senderInstitutionCode`/`senderAccountNumber` (`payin_details.debtor_bsb`/`debtor_account`) are both set or both `null`.
- HTTP outcomes: unknown channel 404; channel or source not `ACTIVE` 403 `CHANNEL_DISABLED`; no key configured 503; bad signature/stale/malformed header 401 and **nothing stored**; body not JSON 400 and nothing stored; CONVERTED/DUPLICATE/IGNORED/PARSE_FAILED 200; duplicate transaction id 200 and nothing stored; any other error 500.
- Adaptor contract (`channel-adaptor.ts`): `convert` never throws, is pure, builds no match keys, does not change values (minor→major unit conversion is the one documented exception).
- Code, comments and commit messages in English; match the surrounding comment style. Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Existing tests construct `new IntakeService(rawMessages, audit, [adaptor])`. Its constructor signature must not change.
- **No test runs.** The user's standing rule: do not run `jest` (unit or integration). TDD red/green runs are replaced by writing each spec first and verifying with `pnpm typecheck`, `pnpm lint`, `pnpm exec prettier --check`, `pnpm build`. List the test commands in the final hand-off for the user to run.

## Review Focus

Failure modes the spec implies that no happy-path test would catch (each has a test in the owning task):

1. A correctly **signed body that is not valid JSON** → 400, nothing stored (Task 9).
2. The **same signed delivery arriving twice at once** (Zai retries overlapping) → one raw message, one deposit, no 500 (Task 9).
3. A body with **non-ASCII characters** (`debtor_name` "Zoë Nguyễn") must verify, because the signature covers bytes not characters (Tasks 5, 9).
4. **Money edge cases**: `0`, `-5`, `1.5`, `"007"`, `9007199254740993`, unknown currency, a one-digit amount (`5` → `0.05`) (Tasks 3, 6).
5. **Channel or source disabled**, and **no key configured**, must not store anything and must answer 403 / 503, never 200 (Task 9).

## File Structure

New, under `apps/api/src/modules/raw/`:

| File                              | Responsibility                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `adaptors/support/fields.ts`      | Safe readers: `asRecord`, `trimmed`, `optional`, `toDate`, `describe`, `readPath`, `missingFields`, `bothOrNeither` |
| `adaptors/support/money.ts`       | `minorUnitsToDecimal`                                                                                               |
| `channel-connector.ts`            | `ChannelConnector`, `WebhookRequest`, `AuthResult`, `CHANNEL_CONNECTORS`, `ConnectorRegistry`                       |
| `connectors/manual.connector.ts`  | MANUAL as a connector (never reachable by webhook)                                                                  |
| `connectors/zai/zai-signature.ts` | Pure signature header parsing, signing, comparison                                                                  |
| `connectors/zai/zai.adaptor.ts`   | `ZaiAdaptor` (`zai-1`)                                                                                              |
| `connectors/zai/zai.connector.ts` | `ZaiConnector`                                                                                                      |
| `webhook-secrets.ts`              | `WEBHOOK_SECRETS` token, `WebhookSecretProvider`, `EnvWebhookSecretProvider`                                        |

New, under `apps/api/src/modules/webhooks/`: `webhooks.module.ts`, `webhook.controller.ts`, `webhook-channel.repository.ts`, `webhook-response.ts`.

Other new: `db/migrations/20261022000019_zai_channel.sql`, `apps/api/src/scripts/zai-prelive-setup.ts`, `scripts/zai-prelive-setup.sh`, matching `*.spec.ts` / `*.int-spec.ts` files.

Modified: `config/app-config.ts`, `config/app-config.spec.ts`, `scripts/dev-api.sh`, `packages/shared/src/raw.ts`, `modules/raw/adaptors/manual.adaptor.ts`, `modules/raw/raw.module.ts`, `modules/raw/index.ts`, `modules/auth/session.guard.ts`, `common/http/openapi.ts`, `test/openapi.int-spec.ts`, `main.ts`, `app.module.ts`, `package.json`, `docs/openapi.*`, `docs/PROJECT_OVERVIEW.md`, the spec (one-line order note).

All paths below are relative to `/Users/guannanruan/balance_ops_service/stp`.

---

### Task 1: Webhook configuration

**Files:**

- Modify: `apps/api/src/config/app-config.ts`
- Modify: `apps/api/src/config/app-config.spec.ts`
- Modify: `scripts/dev-api.sh`

**Interfaces:**

- Produces: `AppConfig.webhooks: { readonly zaiSecret: string | null; readonly toleranceSeconds: number }`

- [ ] **Step 1: Add the failing spec** — append to `apps/api/src/config/app-config.spec.ts`:

```ts
describe('loadConfig: webhooks', () => {
  const SECRET = 'zai-test-secret-0123456789abcdefghijkl';

  it('has no Zai secret and a five minute tolerance by default', () => {
    const config = loadConfig({ ...VALID });
    expect(config.webhooks.zaiSecret).toBeNull();
    expect(config.webhooks.toleranceSeconds).toBe(300);
  });

  it('reads the Zai secret and the tolerance', () => {
    const config = loadConfig({
      ...VALID,
      ZAI_WEBHOOK_SECRET: SECRET,
      WEBHOOK_TOLERANCE_SECONDS: '120',
    });
    expect(config.webhooks.zaiSecret).toBe(SECRET);
    expect(config.webhooks.toleranceSeconds).toBe(120);
  });

  it('treats an empty Zai secret as not set', () => {
    expect(loadConfig({ ...VALID, ZAI_WEBHOOK_SECRET: '' }).webhooks.zaiSecret).toBeNull();
  });

  it('refuses a secret under 32 characters, without printing it', () => {
    const short = 'short-secret-value';
    let message = '';
    try {
      loadConfig({ ...VALID, ZAI_WEBHOOK_SECRET: short });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain('ZAI_WEBHOOK_SECRET');
    expect(message).not.toContain(short);
  });

  it('refuses a tolerance outside 30 to 3600 seconds', () => {
    expect(() => loadConfig({ ...VALID, WEBHOOK_TOLERANCE_SECONDS: '5' })).toThrow(
      /WEBHOOK_TOLERANCE_SECONDS/,
    );
    expect(() => loadConfig({ ...VALID, WEBHOOK_TOLERANCE_SECONDS: '7200' })).toThrow(
      /WEBHOOK_TOLERANCE_SECONDS/,
    );
    expect(() => loadConfig({ ...VALID, WEBHOOK_TOLERANCE_SECONDS: 'abc' })).toThrow(
      /WEBHOOK_TOLERANCE_SECONDS/,
    );
  });
});
```

- [ ] **Step 2: Add the two variables to the zod schema** — in `apps/api/src/config/app-config.ts`, immediately after the `ROOROO_EX_MOCK_SCENARIO: z ... ,` entry inside `const schema = z.object({ ... })`:

```ts
  /**
   * The key Zai signs webhooks with (`Webhooks-signature`). Zai accepts only a key of at least 32
   * ASCII bytes, so the same rule is applied here. Absent or empty means webhooks from Zai are
   * answered 503 until it is set: refusing is safer than accepting unsigned deposits.
   *
   * Never logged: the validation message names the variable, not the value.
   */
  ZAI_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? undefined : v))
    .refine(
      (v) => v === undefined || /^[\x20-\x7e]{32,}$/.test(v),
      'must be at least 32 printable ASCII characters',
    ),
  /** How far a webhook's signed timestamp may be from our clock, in seconds. */
  WEBHOOK_TOLERANCE_SECONDS: z
    .string()
    .optional()
    .default('300')
    .refine(
      (v) => /^[1-9][0-9]*$/.test(v) && Number(v) >= 30 && Number(v) <= 3600,
      'must be a whole number of seconds from 30 to 3600',
    )
    .transform(Number),
```

- [ ] **Step 3: Expose it on `AppConfig`** — in the `export interface AppConfig` block add after `readonly roorooEx: RooRooExConfig;`:

```ts
  readonly webhooks: {
    /** Null when `ZAI_WEBHOOK_SECRET` is not set. */
    readonly zaiSecret: string | null;
    readonly toleranceSeconds: number;
  };
```

and in the object `loadConfig` returns, after the `roorooEx: { ... },` entry:

```ts
    webhooks: {
      zaiSecret: d.ZAI_WEBHOOK_SECRET ?? null,
      toleranceSeconds: d.WEBHOOK_TOLERANCE_SECONDS,
    },
```

- [ ] **Step 4: Pass the variables through `dev-api.sh`** — in the `case "$key" in` block of `scripts/dev-api.sh`, after the `STP_ROOROO_EX_*)` line add:

```bash
      # Webhook settings pass through under the API's own names (STP_ZAI_WEBHOOK_SECRET ->
      # ZAI_WEBHOOK_SECRET). Empty ones are left unset so the API's defaults apply.
      STP_ZAI_WEBHOOK_SECRET|STP_WEBHOOK_TOLERANCE_SECONDS)
        if [[ -n "$value" ]]; then export "${key#STP_}=$value"; fi ;;
```

- [ ] **Step 5: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec prettier --check apps/api/src/config scripts/dev-api.sh 2>&1 | tail -3` (prettier ignores `.sh`; only the `.ts` files are checked)
Expected: no TypeScript errors; prettier clean for the `.ts` files.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/config scripts/dev-api.sh
git commit -m "feat(config): webhook signing key and timestamp tolerance

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: ZAI channel data and shared constants

**Files:**

- Create: `db/migrations/20261022000019_zai_channel.sql`
- Modify: `packages/shared/src/raw.ts`

**Interfaces:**

- Produces: `ZAI_CHANNEL = 'ZAI'`, `ZAI_WEBHOOK_SOURCE = 'ZAI_WEBHOOK'` exported from `@stp/shared`; rows in `stp.channel`, `stp.channel_rail`, `stp.channel_source`.

- [ ] **Step 1: Write the migration** — `db/migrations/20261022000019_zai_channel.sql`:

```sql
-- migrate:up

-- The Zai channel (Australian bank deposits by webhook).
--
-- Decided 2026-10-22:
--  * One source, ZAI_WEBHOOK. Zai publishes no source IPs, so a push is identified by its
--    signature (checked in the API before anything is stored), not by an address.
--  * Rail FIAT only: Zai carries NPP, direct credit and BPAY deposits, all bank money.
--  * ACTIVE from the start. With no signing key configured the endpoint answers 503, so
--    nothing is accepted before the key is set.
INSERT INTO stp.channel (channel_code, channel_name, status) VALUES ('ZAI', 'Zai', 'ACTIVE');
INSERT INTO stp.channel_rail (channel_code, rail) VALUES ('ZAI', 'FIAT');
INSERT INTO stp.channel_source (channel_code, source_address, status, note)
VALUES ('ZAI', 'ZAI_WEBHOOK', 'ACTIVE',
        'Zai webhook, authenticated by the Webhooks-signature header');

-- migrate:down

DELETE FROM stp.channel_source WHERE channel_code = 'ZAI';
DELETE FROM stp.channel_rail WHERE channel_code = 'ZAI';
DELETE FROM stp.channel WHERE channel_code = 'ZAI';
```

- [ ] **Step 2: Add the constants** — in `packages/shared/src/raw.ts`, directly after the `CONSOLE_SOURCE` line (`export const CONSOLE_SOURCE = 'CONSOLE';`):

```ts
/** The Zai channel and its one webhook source (`stp.channel`, `stp.channel_source`). */
export const ZAI_CHANNEL = 'ZAI';
export const ZAI_WEBHOOK_SOURCE = 'ZAI_WEBHOOK';
```

- [ ] **Step 3: Apply to the dev and test databases**

Run: `pnpm db:migrate`
Expected: dbmate applies `20261022000019_zai_channel.sql` to `stp_db` and `stp_db_test`.

- [ ] **Step 4: Verify** — read-only:

Run: `docker exec balance-ops-postgres psql -U balance_ops_user -d stp_db -Atc "select c.channel_code, c.status, r.rail, s.source_address from stp.channel c join stp.channel_rail r using (channel_code) join stp.channel_source s using (channel_code) where channel_code = 'ZAI'"`
Expected: `ZAI|ACTIVE|FIAT|ZAI_WEBHOOK`

- [ ] **Step 5: Commit**

```bash
git add db/migrations/20261022000019_zai_channel.sql packages/shared/src/raw.ts
git commit -m "feat(db): add the ZAI channel, FIAT rail and webhook source

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Shared adaptor helpers

**Files:**

- Create: `apps/api/src/modules/raw/adaptors/support/fields.ts`
- Create: `apps/api/src/modules/raw/adaptors/support/fields.spec.ts`
- Create: `apps/api/src/modules/raw/adaptors/support/money.ts`
- Create: `apps/api/src/modules/raw/adaptors/support/money.spec.ts`
- Modify: `apps/api/src/modules/raw/adaptors/manual.adaptor.ts` (use the shared helpers; behaviour unchanged)

**Interfaces:**

- Produces (all from `adaptors/support/fields.ts`):
  - `asRecord(value: unknown): Record<string, unknown> | null`
  - `trimmed(value: unknown): string`
  - `optional(value: unknown): string | null`
  - `toDate(value: unknown): Date | null`
  - `describe(value: unknown): string`
  - `readPath(value: unknown, path: readonly string[]): unknown`
  - `missingFields(fields: Readonly<Record<string, unknown>>): string[]` (names whose value is `null`, `undefined` or a blank string)
  - `bothOrNeither(a: string | null, b: string | null): readonly [string | null, string | null]`
- Produces (from `adaptors/support/money.ts`): `minorUnitsToDecimal(amount: unknown, currency: string): string | null`

- [ ] **Step 1: Write the field-helper spec** — `apps/api/src/modules/raw/adaptors/support/fields.spec.ts`:

```ts
import {
  asRecord,
  bothOrNeither,
  describe as describeValue,
  missingFields,
  optional,
  readPath,
  toDate,
  trimmed,
} from './fields';

describe('asRecord', () => {
  it('accepts a plain object only', () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toBeNull();
    expect(asRecord([1])).toBeNull();
    expect(asRecord('x')).toBeNull();
    expect(asRecord(undefined)).toBeNull();
  });
});

describe('trimmed and optional', () => {
  it('trim a string and treat anything else as empty', () => {
    expect(trimmed('  a ')).toBe('a');
    expect(trimmed(5)).toBe('');
    expect(optional('  a ')).toBe('a');
    expect(optional('   ')).toBeNull();
    expect(optional(5)).toBeNull();
    expect(optional(null)).toBeNull();
  });
});

describe('toDate', () => {
  it('reads an ISO string or a Date and refuses the rest', () => {
    expect(toDate('2026-10-07T01:02:03.000Z')?.toISOString()).toBe('2026-10-07T01:02:03.000Z');
    expect(toDate(new Date('2026-10-07T00:00:00Z'))?.toISOString()).toBe(
      '2026-10-07T00:00:00.000Z',
    );
    expect(toDate('not a date')).toBeNull();
    expect(toDate('')).toBeNull();
    expect(toDate(12345)).toBeNull();
    expect(toDate(new Date('nope'))).toBeNull();
  });
});

describe('describe', () => {
  it('names the kind of value without quoting it', () => {
    expect(describeValue(null)).toBe('null');
    expect(describeValue(undefined)).toBe('nothing');
    expect(describeValue([1])).toBe('an array');
    expect(describeValue('secret-account-number')).toBe('string');
    expect(describeValue(5)).toBe('number');
  });
});

describe('readPath', () => {
  it('follows keys through objects and returns undefined on a break', () => {
    const value = { a: { b: { c: 7 } }, list: [1] };
    expect(readPath(value, ['a', 'b', 'c'])).toBe(7);
    expect(readPath(value, ['a', 'x', 'c'])).toBeUndefined();
    expect(readPath(value, ['list', '0'])).toBeUndefined();
    expect(readPath(null, ['a'])).toBeUndefined();
  });
});

describe('missingFields', () => {
  it('lists the names that are null, undefined or blank', () => {
    expect(missingFields({ id: 'x', currency: '', amount: null, created_at: undefined })).toEqual([
      'currency',
      'amount',
      'created_at',
    ]);
    expect(missingFields({ id: 'x', amount: 0 })).toEqual([]);
  });
});

describe('bothOrNeither', () => {
  it('keeps a pair and drops a half', () => {
    expect(bothOrNeither('062000', '1234')).toEqual(['062000', '1234']);
    expect(bothOrNeither('062000', null)).toEqual([null, null]);
    expect(bothOrNeither(null, '1234')).toEqual([null, null]);
    expect(bothOrNeither(null, null)).toEqual([null, null]);
  });
});
```

- [ ] **Step 2: Write the money spec** — `apps/api/src/modules/raw/adaptors/support/money.spec.ts`:

```ts
import { minorUnitsToDecimal } from './money';

describe('minorUnitsToDecimal', () => {
  it.each([
    [100, 'AUD', '1.00'],
    [5, 'AUD', '0.05'],
    [12345, 'AUD', '123.45'],
    [10000000, 'AUD', '100000.00'],
    ['250', 'aud', '2.50'],
    [' 250 ', 'AUD', '2.50'],
  ])('converts %p %s to %s', (amount, currency, expected) => {
    expect(minorUnitsToDecimal(amount, currency)).toBe(expected);
  });

  it.each([
    [0, 'AUD'],
    [-5, 'AUD'],
    [1.5, 'AUD'],
    ['007', 'AUD'],
    ['1.50', 'AUD'],
    ['', 'AUD'],
    [null, 'AUD'],
    [undefined, 'AUD'],
    [{}, 'AUD'],
    [Number.NaN, 'AUD'],
    [Number.POSITIVE_INFINITY, 'AUD'],
    [9007199254740993, 'AUD'],
    [100, 'XYZ'],
    [100, ''],
  ])('refuses %p in %p', (amount, currency) => {
    expect(minorUnitsToDecimal(amount, currency)).toBeNull();
  });

  it('keeps a whole decimal string for a larger amount than a number can hold', () => {
    expect(minorUnitsToDecimal('900719925474099312', 'AUD')).toBe('9007199254740993.12');
  });
});
```

- [ ] **Step 3: Implement `fields.ts`**:

```ts
/**
 * Small readers for adaptors. A payload is whatever arrived, so every one of these takes
 * `unknown` and answers `null` / `undefined` rather than throwing (the adaptor contract, rule 1).
 */

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** A required string, trimmed. Empty becomes empty, which callers treat as missing. */
export function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * An optional string: absent, null or blank all become null.
 *
 * '' in a text column would mean "nobody entered anything", which is what null already means,
 * and two spellings of the same fact make every later query ask for both.
 */
export function optional(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : t;
}

/** Accepts an ISO string or a Date. Rejects anything that parses to an invalid date. */
export function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** For error messages: says what arrived without quoting a value that may be sensitive. */
export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  return Array.isArray(value) ? 'an array' : typeof value;
}

/** Follows object keys. Anything that is not an object on the way down gives `undefined`. */
export function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    const record = asRecord(current);
    if (record === null) return undefined;
    current = record[key];
  }
  return current;
}

/** The names, in the order given, whose value is null, undefined or a blank string. */
export function missingFields(fields: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(fields)
    .filter(([, v]) => v === null || v === undefined || (typeof v === 'string' && v.trim() === ''))
    .map(([name]) => name);
}

/**
 * A pair that identifies something only when whole: an institution code without an account
 * number (or the reverse) identifies nothing, so a half is dropped rather than stored.
 */
export function bothOrNeither(
  a: string | null,
  b: string | null,
): readonly [string | null, string | null] {
  return a !== null && b !== null ? [a, b] : [null, null];
}
```

- [ ] **Step 4: Implement `money.ts`**:

```ts
/**
 * How many digits after the decimal point a currency's smallest unit is. A channel that sends
 * "minor units" (cents) needs this to say what the amount is. Only currencies a channel has
 * actually sent are listed: guessing an exponent would credit a customer ten or a hundred times
 * the wrong amount, so an unlisted currency is refused instead.
 */
const MINOR_UNIT_DIGITS: Readonly<Record<string, number>> = { AUD: 2 };

/**
 * Converts an amount in a currency's smallest unit to a decimal string, or null if it is not a
 * positive whole number of a known currency.
 *
 * String arithmetic only: `numeric(38,18)` outgrows a float, and a rounding error here would be
 * in the amount credited. A number above `Number.MAX_SAFE_INTEGER` has already lost digits by
 * the time it arrives, so it is refused; a digit string of any length is exact.
 */
export function minorUnitsToDecimal(amount: unknown, currency: string): string | null {
  const digits = MINOR_UNIT_DIGITS[currency.trim().toUpperCase()];
  if (digits === undefined) return null;

  let whole: string;
  if (typeof amount === 'number') {
    if (!Number.isSafeInteger(amount) || amount <= 0) return null;
    whole = String(amount);
  } else if (typeof amount === 'string') {
    whole = amount.trim();
    if (!/^[1-9][0-9]*$/.test(whole)) return null;
  } else {
    return null;
  }

  if (digits === 0) return whole;
  const padded = whole.padStart(digits + 1, '0');
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}
```

- [ ] **Step 5: Make `ManualAdaptor` use the shared helpers** — in `apps/api/src/modules/raw/adaptors/manual.adaptor.ts`: add the import and delete the five local functions.

Add after the existing imports:

```ts
import { asRecord, describe, optional, toDate, trimmed } from './support/fields';
```

Delete from the file the local definitions of `asRecord`, `trimmed`, `optional`, `toDate` and `describe` (the block from `function asRecord(` through the end of `describe`, including their doc comments). Keep `ok`, `failed` and the `CommonFields` type.

- [ ] **Step 6: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/modules/raw && pnpm exec prettier --check apps/api/src/modules/raw`
Expected: clean. `manual.adaptor.spec.ts` is unchanged and must still type-check.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/raw/adaptors
git commit -m "refactor(raw): shared adaptor helpers and minor-unit conversion

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Channel connector interface, registry, and the MANUAL connector

**Files:**

- Create: `apps/api/src/modules/raw/channel-connector.ts`
- Create: `apps/api/src/modules/raw/channel-connector.spec.ts`
- Create: `apps/api/src/modules/raw/connectors/manual.connector.ts`
- Modify: `apps/api/src/modules/raw/raw.module.ts`
- Modify: `apps/api/src/modules/raw/index.ts`

**Interfaces:**

- Consumes: `ChannelAdaptor`, `ManualAdaptor`, `CHANNEL_ADAPTORS`.
- Produces:
  - `interface WebhookRequest { readonly rawBody: Buffer; readonly headers: Readonly<Record<string, string | undefined>>; readonly receivedAt: Date }` (header names lower-case)
  - `type AuthFailure = 'NOT_CONFIGURED' | 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED'`
  - `type AuthResult = { readonly ok: true } | { readonly ok: false; readonly reason: AuthFailure }`
  - `interface ChannelConnector { readonly channelCode: string; readonly sourceAddress: string; readonly adaptor: ChannelAdaptor; authenticate(req: WebhookRequest): AuthResult; eventId(payload: unknown, rawBody: Buffer): string }`
  - `const CHANNEL_CONNECTORS = 'CHANNEL_CONNECTORS'`
  - `class ConnectorRegistry { constructor(connectors: readonly ChannelConnector[]); get(channelCode: string): ChannelConnector | undefined; adaptors(): readonly ChannelAdaptor[] }`
  - `class ManualConnector implements ChannelConnector`

- [ ] **Step 1: Write the spec** — `apps/api/src/modules/raw/channel-connector.spec.ts`:

```ts
import { ConnectorRegistry, type ChannelConnector } from './channel-connector';
import type { ChannelAdaptor } from './channel-adaptor';
import { ManualConnector } from './connectors/manual.connector';
import { ManualAdaptor } from './adaptors/manual.adaptor';

const adaptor = (channelCode: string): ChannelAdaptor => ({
  channelCode,
  adaptorVersion: 'test-1',
  convert: () => ({ outcome: 'IGNORED', reason: 'test' }),
});

const connector = (channelCode: string): ChannelConnector => ({
  channelCode,
  sourceAddress: `${channelCode}_SRC`,
  adaptor: adaptor(channelCode),
  authenticate: () => ({ ok: true }),
  eventId: () => 'e',
});

describe('ConnectorRegistry', () => {
  it('finds a connector by channel code and lists the adaptors', () => {
    const a = connector('AAA');
    const b = connector('BBB');
    const registry = new ConnectorRegistry([a, b]);
    expect(registry.get('AAA')).toBe(a);
    expect(registry.get('ZZZ')).toBeUndefined();
    expect(registry.adaptors()).toEqual([a.adaptor, b.adaptor]);
  });

  it('refuses two connectors for one channel', () => {
    expect(() => new ConnectorRegistry([connector('AAA'), connector('AAA')])).toThrow(/AAA/);
  });

  it('refuses a connector whose adaptor is for another channel', () => {
    const wrong: ChannelConnector = { ...connector('AAA'), adaptor: adaptor('BBB') };
    expect(() => new ConnectorRegistry([wrong])).toThrow(/AAA/);
  });
});

describe('ManualConnector', () => {
  const manual = new ManualConnector(new ManualAdaptor());

  it('is the MANUAL channel from the CONSOLE source', () => {
    expect(manual.channelCode).toBe('MANUAL');
    expect(manual.sourceAddress).toBe('CONSOLE');
  });

  it('never authenticates a webhook: manual entries do not arrive that way', () => {
    const result = manual.authenticate({
      rawBody: Buffer.from('{}'),
      headers: {},
      receivedAt: new Date(),
    });
    expect(result).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
  });
});
```

- [ ] **Step 2: Write `channel-connector.ts`**:

```ts
import type { ChannelAdaptor } from './channel-adaptor';

/** A webhook request as the connector sees it: the bytes, the headers, and when it landed. */
export interface WebhookRequest {
  /** Exactly as received. The signature covers these bytes, and so does the evidence we keep. */
  readonly rawBody: Buffer;
  /** Header names in lower case, as Node delivers them. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The moment the request arrived, taken before any database work. */
  readonly receivedAt: Date;
}

/** Why a request was not accepted as coming from the channel. */
export type AuthFailure = 'NOT_CONFIGURED' | 'BAD_SIGNATURE' | 'STALE' | 'MALFORMED';

export type AuthResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: AuthFailure };

/**
 * Everything one channel contributes, in one object.
 *
 * The three parts used to be separate registrations, which allows an adaptor with no
 * authentication in front of it. Here a channel cannot be registered without all three, and the
 * rest of the system (match engine, crediting, console) never learns which channel it was.
 *
 * `authenticate` and `eventId` never throw, for the reason `ChannelAdaptor.convert` never does:
 * a throw becomes a 500, the provider retries, and a forged request costs a retry loop.
 */
export interface ChannelConnector {
  /** Must match a `stp.channel.channel_code` row. */
  readonly channelCode: string;
  /** The `stp.channel_source` row this channel's messages are stored under. */
  readonly sourceAddress: string;
  readonly adaptor: ChannelAdaptor;
  /** Is this request really from the channel? Called before anything is stored. */
  authenticate(req: WebhookRequest): AuthResult;
  /**
   * The dedupe key, with `sourceAddress`: the same event delivered again must give the same
   * string. Providers that send no event id derive one from the payload.
   */
  eventId(payload: unknown, rawBody: Buffer): string;
}

/** Injection token for the list of connectors; a new channel is one more entry. */
export const CHANNEL_CONNECTORS = 'CHANNEL_CONNECTORS';

/** The one place channels are looked up. */
export class ConnectorRegistry {
  private readonly byChannel: ReadonlyMap<string, ChannelConnector>;

  constructor(connectors: readonly ChannelConnector[]) {
    const map = new Map<string, ChannelConnector>();
    for (const c of connectors) {
      if (map.has(c.channelCode)) {
        throw new Error(`two connectors are registered for channel ${c.channelCode}`);
      }
      if (c.adaptor.channelCode !== c.channelCode) {
        throw new Error(
          `connector ${c.channelCode} carries the adaptor for ${c.adaptor.channelCode}`,
        );
      }
      map.set(c.channelCode, c);
    }
    this.byChannel = map;
  }

  get(channelCode: string): ChannelConnector | undefined {
    return this.byChannel.get(channelCode);
  }

  /** The adaptors, for `IntakeService`, which only converts. */
  adaptors(): readonly ChannelAdaptor[] {
    return [...this.byChannel.values()].map((c) => c.adaptor);
  }
}
```

- [ ] **Step 3: Write `connectors/manual.connector.ts`**:

```ts
import { Injectable } from '@nestjs/common';
import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import { ManualAdaptor } from '../adaptors/manual.adaptor';
import type { AuthResult, ChannelConnector } from '../channel-connector';

/**
 * MANUAL as a connector, so `IntakeService` has one kind of thing to look up.
 *
 * A manual entry never arrives as a webhook: an operator submits it through the console, with a
 * session. `authenticate` therefore refuses always, and the webhook endpoint answers 401 for
 * `/webhooks/manual` even if someone tries it. The event id is generated by the raw layer, not
 * read from a payload.
 */
@Injectable()
export class ManualConnector implements ChannelConnector {
  readonly channelCode = MANUAL_CHANNEL;
  readonly sourceAddress = CONSOLE_SOURCE;

  constructor(readonly adaptor: ManualAdaptor) {}

  authenticate(): AuthResult {
    return { ok: false, reason: 'NOT_CONFIGURED' };
  }

  eventId(): string {
    throw new Error('MANUAL has no provider event id; the raw layer generates one');
  }
}
```

- [ ] **Step 4: Rewire `raw.module.ts`** — replace the whole file with:

```ts
import { Module } from '@nestjs/common';
import { ManualAdaptor } from './adaptors/manual.adaptor';
import { CHANNEL_ADAPTORS } from './channel-adaptor';
import { CHANNEL_CONNECTORS, ConnectorRegistry, type ChannelConnector } from './channel-connector';
import { ManualConnector } from './connectors/manual.connector';
import { IntakeService } from './intake.service';
import { RawMessageService } from './raw-message.service';

/**
 * The raw intake layer: original → unified → central transaction table.
 *
 * The only registration is `CHANNEL_CONNECTORS`: a channel is one connector (authentication, event
 * id and adaptor together) and one line in the factory below. `CHANNEL_ADAPTORS`, which
 * `IntakeService` takes, is derived from it, so an adaptor cannot be registered without its
 * authentication.
 */
@Module({
  providers: [
    ManualAdaptor,
    ManualConnector,
    {
      provide: CHANNEL_CONNECTORS,
      useFactory: (manual: ManualConnector): readonly ChannelConnector[] => [manual],
      inject: [ManualConnector],
    },
    {
      provide: ConnectorRegistry,
      useFactory: (connectors: readonly ChannelConnector[]) => new ConnectorRegistry(connectors),
      inject: [CHANNEL_CONNECTORS],
    },
    {
      provide: CHANNEL_ADAPTORS,
      useFactory: (registry: ConnectorRegistry) => registry.adaptors(),
      inject: [ConnectorRegistry],
    },
    RawMessageService,
    IntakeService,
  ],
  exports: [IntakeService, RawMessageService, ConnectorRegistry],
})
export class RawModule {}
```

- [ ] **Step 5: Export from `index.ts`** — add to `apps/api/src/modules/raw/index.ts` after the `CHANNEL_ADAPTORS` export:

```ts
export { ConnectorRegistry, CHANNEL_CONNECTORS } from './channel-connector';
export type {
  AuthFailure,
  AuthResult,
  ChannelConnector,
  WebhookRequest,
} from './channel-connector';
```

- [ ] **Step 6: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/modules/raw && pnpm exec prettier --check apps/api/src/modules/raw`
Expected: clean. The seven existing tests that call `new IntakeService(…, [new ManualAdaptor()])` must still type-check (constructor unchanged).

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/raw
git commit -m "feat(raw): channel connector interface and registry

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Zai signature (pure)

**Files:**

- Create: `apps/api/src/modules/raw/connectors/zai/zai-signature.ts`
- Create: `apps/api/src/modules/raw/connectors/zai/zai-signature.spec.ts`

**Interfaces:**

- Produces:
  - `parseSignatureHeader(header: string | undefined): { readonly timestamp: number; readonly signatures: readonly string[] } | null`
  - `signZai(secret: string, timestamp: string, rawBody: Buffer): string`
  - `anySignatureMatches(expected: string, provided: readonly string[]): boolean`

- [ ] **Step 1: Write the spec** — fixed vector computed independently with Python (`hmac`, `hashlib`, `base64.urlsafe_b64encode(...).rstrip('=')`):

```ts
import { anySignatureMatches, parseSignatureHeader, signZai } from './zai-signature';

const SECRET = 'zai-test-secret-0123456789abcdefghijkl';
const TIMESTAMP = '1790000000';
const BODY = Buffer.from(
  '{"transactions":{"id":"4fe213f0-a4a1-0139-7adf-0a58a9feac03","state":"successful"}}',
);
/** Computed outside this code base with Python's hmac + base64.urlsafe_b64encode, padding removed. */
const KNOWN = '7XexFa2HNAU-64iddxdd4ItWzHcfZoaKKKyuVQlzGFc';

describe('signZai', () => {
  it('matches the independently computed value', () => {
    expect(signZai(SECRET, TIMESTAMP, BODY)).toBe(KNOWN);
  });

  it('has no padding and uses the URL-safe alphabet', () => {
    const sig = signZai(SECRET, TIMESTAMP, BODY);
    expect(sig).not.toContain('=');
    expect(sig).not.toMatch(/[+/]/);
  });

  it('covers the timestamp and the exact bytes', () => {
    expect(signZai(SECRET, '1790000001', BODY)).not.toBe(KNOWN);
    expect(signZai(SECRET, TIMESTAMP, Buffer.from(`${BODY.toString()} `))).not.toBe(KNOWN);
    expect(signZai('another-secret-0123456789abcdefghijklmn', TIMESTAMP, BODY)).not.toBe(KNOWN);
  });

  it('signs the bytes, so a multi-byte character is not re-encoded', () => {
    const body = Buffer.from('{"debtor_name":"Zoë Nguyễn"}', 'utf8');
    expect(signZai(SECRET, TIMESTAMP, body)).toBe(signZai(SECRET, TIMESTAMP, Buffer.from(body)));
    // Re-encoding the text as latin1 truncates 'ễ' to a single byte, so the bytes (and the signature) differ.
    expect(signZai(SECRET, TIMESTAMP, body)).not.toBe(
      signZai(SECRET, TIMESTAMP, Buffer.from(body.toString('utf8'), 'latin1')),
    );
  });
});

describe('parseSignatureHeader', () => {
  it('reads the timestamp and one signature', () => {
    expect(parseSignatureHeader(`t=${TIMESTAMP},v=${KNOWN}`)).toEqual({
      timestamp: 1790000000,
      signatures: [KNOWN],
    });
  });

  it('reads several signatures and ignores spaces and unknown keys', () => {
    expect(parseSignatureHeader(` t=${TIMESTAMP} , v=aaa , v=bbb , x=1 `)).toEqual({
      timestamp: 1790000000,
      signatures: ['aaa', 'bbb'],
    });
  });

  it.each([
    [undefined],
    [''],
    ['garbage'],
    ['v=abc'],
    ['t=1790000000'],
    ['t=abc,v=abc'],
    ['t=-5,v=abc'],
    ['t=1790000000,v='],
    ['t=12345678901234567890,v=abc'],
  ])('refuses %p', (header) => {
    expect(parseSignatureHeader(header)).toBeNull();
  });
});

describe('anySignatureMatches', () => {
  it('accepts when any provided signature equals the expected one', () => {
    expect(anySignatureMatches(KNOWN, ['nope', KNOWN])).toBe(true);
  });

  it('refuses a different signature, a shorter one, an empty list', () => {
    expect(anySignatureMatches(KNOWN, ['x'.repeat(KNOWN.length)])).toBe(false);
    expect(anySignatureMatches(KNOWN, [KNOWN.slice(0, -1)])).toBe(false);
    expect(anySignatureMatches(KNOWN, [])).toBe(false);
  });
});
```

- [ ] **Step 2: Implement `zai-signature.ts`**:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Zai signs a webhook as `HMAC-SHA256(secret, t + "." + body)`, base64url without padding, and
 * sends `Webhooks-signature: t=<unix seconds>,v=<signature>` (several `v` while a key rotates).
 * https://developer.hellozai.com/docs/verify-webhook-signatures
 *
 * Everything here is pure and never throws on input: the header is whatever an attacker sent.
 */

export interface ParsedSignatureHeader {
  /** Unix seconds, as Zai signed it. */
  readonly timestamp: number;
  readonly signatures: readonly string[];
}

export function parseSignatureHeader(header: string | undefined): ParsedSignatureHeader | null {
  if (!header) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === 't' && /^[0-9]{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v' && value !== '') signatures.push(value);
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/**
 * The timestamp is the string Zai sent, not a re-formatted number, and the body is the raw
 * bytes: signing a parsed-and-reserialised body would not match, since spacing and key order
 * may differ.
 */
export function signZai(secret: string, timestamp: string, rawBody: Buffer): string {
  return createHmac('sha256', secret)
    .update(timestamp)
    .update('.')
    .update(rawBody)
    .digest('base64url');
}

/** Constant-time comparison against every provided signature; length is checked first. */
export function anySignatureMatches(expected: string, provided: readonly string[]): boolean {
  const want = Buffer.from(expected);
  let matched = false;
  for (const candidate of provided) {
    const got = Buffer.from(candidate);
    // `timingSafeEqual` throws on different lengths, so a length mismatch is a plain "no".
    if (got.length === want.length && timingSafeEqual(got, want)) matched = true;
  }
  return matched;
}
```

- [ ] **Step 3: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/modules/raw/connectors && pnpm exec prettier --check apps/api/src/modules/raw/connectors`
Expected: clean. (`digest('base64url')` is already unpadded in Node; the spec's no-`=` assertion keeps it honest.)

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/modules/raw/connectors/zai
git commit -m "feat(raw): Zai webhook signature primitives

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: ZaiAdaptor (`zai-1`)

**Files:**

- Create: `apps/api/src/modules/raw/connectors/zai/zai.adaptor.ts`
- Create: `apps/api/src/modules/raw/connectors/zai/zai.adaptor.spec.ts`
- Modify: `apps/api/src/modules/raw/channel-adaptor.ts` (contract note, rule 4)

**Interfaces:**

- Consumes: helpers from Task 3; `ChannelAdaptor`, `ConversionResult`, `UnifiedDepositMessage`.
- Produces: `class ZaiAdaptor implements ChannelAdaptor` with `channelCode = ZAI_CHANNEL`, `adaptorVersion = 'zai-1'`.

- [ ] **Step 1: Write the spec** — `zai.adaptor.spec.ts`. The payload shapes are those documented at https://developer.hellozai.com/docs/webhooks (field-level, not a captured sample); Task 10's pre-live run replaces them with captured fixtures.

```ts
import { ZaiAdaptor } from './zai.adaptor';

const adaptor = new ZaiAdaptor();
const RECEIVED = { receivedAt: new Date('2026-10-22T00:00:00.000Z') };

/** NPP payin by PayID: the one path where Zai includes the payer's bank details. */
const nppByPayId = () => ({
  transactions: {
    id: '4fe213f0-a4a1-0139-7adf-0a58a9feac03',
    created_at: '2026-10-21T23:50:40.960Z',
    updated_at: '2026-10-21T23:50:40.965Z',
    type: 'deposit',
    type_method: 'npp_payin',
    state: 'successful',
    user_id: 'buyer-1052152410015',
    account_id: '3bf86450-a498-0139-7556-0a58a9feac03',
    account_type: 'wallet_account',
    amount: 12345,
    currency: 'AUD',
    debit_credit: 'credit',
    payin_details: {
      debtor_name: 'Zoë Nguyễn',
      debtor_bsb: '062-000',
      debtor_account: '10482231',
      remittance_information: 'INV-88',
      end_to_end_id: 'E2E1',
    },
  },
});

/** NPP payin to a virtual account's BSB and number: no payer details. */
const nppToVirtualAccount = () => {
  const p = nppByPayId();
  return { transactions: { ...p.transactions, payin_details: null } };
};

function converted(payload: unknown) {
  const result = adaptor.convert(payload, RECEIVED);
  if (result.outcome !== 'CONVERTED') {
    throw new Error(`expected CONVERTED, got ${JSON.stringify(result)}`);
  }
  return result.message;
}

describe('ZaiAdaptor identity', () => {
  it('is the ZAI channel at version zai-1', () => {
    expect(adaptor.channelCode).toBe('ZAI');
    expect(adaptor.adaptorVersion).toBe('zai-1');
  });
});

describe('ZaiAdaptor: a completed NPP deposit with payer details', () => {
  it('maps every field', () => {
    expect(converted(nppByPayId())).toEqual({
      rail: 'FIAT',
      providerTxnId: '4fe213f0-a4a1-0139-7adf-0a58a9feac03',
      currency: 'AUD',
      amount: '123.45',
      feeAmount: null,
      providerStatus: 'successful',
      occurredAt: new Date('2026-10-21T23:50:40.960Z'),
      senderAccountName: 'Zoë Nguyễn',
      senderInstitutionCode: '062-000',
      senderAccountNumber: '10482231',
      reference: 'INV-88',
      receivingAccount: '3bf86450-a498-0139-7556-0a58a9feac03',
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    });
  });
});

describe('ZaiAdaptor: a deposit with no payer details', () => {
  it('converts with the sender empty, so matching sends it to Waiting Confirm', () => {
    const m = converted(nppToVirtualAccount());
    expect(m.senderAccountName).toBeNull();
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
    expect(m.amount).toBe('123.45');
  });

  it('converts a payload with no payin_details key at all (direct credit, BPAY)', () => {
    const p = nppByPayId();
    const { payin_details: _omitted, ...rest } = p.transactions;
    const m = converted({ transactions: { ...rest, type_method: 'direct_credit' } });
    expect(m.senderInstitutionCode).toBeNull();
  });

  it('keeps the BSB and account number together or drops both', () => {
    const p = nppByPayId();
    p.transactions.payin_details.debtor_account = '';
    const m = converted(p);
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
    expect(m.senderAccountName).toBe('Zoë Nguyễn');
  });
});

describe('ZaiAdaptor: what is not a completed deposit is ignored', () => {
  it.each(['pending', 'failed', 'refunded', 'payment_deposited'])('state %s', (state) => {
    const p = nppByPayId();
    p.transactions.state = state;
    expect(adaptor.convert(p, RECEIVED).outcome).toBe('IGNORED');
  });

  it('a payment that is not a deposit', () => {
    const p = nppByPayId();
    p.transactions.type = 'payment';
    expect(adaptor.convert(p, RECEIVED).outcome).toBe('IGNORED');
  });

  it.each([
    [{ message: 'Zai callback test' }],
    [{ virtual_accounts: { id: 'x', status: 'active' } }],
    [{}],
  ])('a payload with no transactions object: %j', (payload) => {
    expect(adaptor.convert(payload, RECEIVED).outcome).toBe('IGNORED');
  });
});

describe('ZaiAdaptor: what cannot be read is a parse failure, never a throw', () => {
  it.each([[null], [undefined], ['text'], [42], [[]]])('payload %p', (payload) => {
    expect(adaptor.convert(payload, RECEIVED).outcome).toBe('PARSE_FAILED');
  });

  it('transactions that is not an object', () => {
    expect(adaptor.convert({ transactions: 'x' }, RECEIVED).outcome).toBe('PARSE_FAILED');
  });

  it.each(['id', 'currency', 'amount', 'created_at'])('missing %s', (field) => {
    const p = nppByPayId() as { transactions: Record<string, unknown> };
    delete p.transactions[field];
    const result = adaptor.convert(p, RECEIVED);
    expect(result.outcome).toBe('PARSE_FAILED');
    if (result.outcome === 'PARSE_FAILED') expect(result.errorMessage).toContain(field);
  });

  it('a deposit with no state', () => {
    const p = nppByPayId() as { transactions: Record<string, unknown> };
    delete p.transactions['state'];
    expect(adaptor.convert(p, RECEIVED).outcome).toBe('PARSE_FAILED');
  });

  it('a created_at that is not a date', () => {
    const p = nppByPayId();
    p.transactions.created_at = 'yesterday';
    expect(adaptor.convert(p, RECEIVED).outcome).toBe('PARSE_FAILED');
  });
});

describe('ZaiAdaptor: money', () => {
  const withAmount = (amount: unknown, currency = 'AUD') => {
    const p = nppByPayId() as { transactions: Record<string, unknown> };
    p.transactions['amount'] = amount;
    p.transactions['currency'] = currency;
    return adaptor.convert(p, RECEIVED);
  };

  it.each([
    [5, '0.05'],
    [100, '1.00'],
    [12345, '123.45'],
  ])('converts %p minor units to %s', (amount, expected) => {
    const r = withAmount(amount);
    expect(r.outcome).toBe('CONVERTED');
    if (r.outcome === 'CONVERTED') expect(r.message.amount).toBe(expected);
  });

  it.each([[0], [-5], [1.5], ['007'], [null], [9007199254740993]])(
    'refuses amount %p',
    (amount) => {
      expect(withAmount(amount).outcome).toBe('PARSE_FAILED');
    },
  );

  it('refuses a currency it has no minor-unit rule for, without guessing', () => {
    const r = withAmount(100, 'XYZ');
    expect(r.outcome).toBe('PARSE_FAILED');
    if (r.outcome === 'PARSE_FAILED') expect(r.errorMessage).toContain('currency');
  });

  it('stores the currency as Zai gave it', () => {
    const r = withAmount(100, 'AUD');
    if (r.outcome === 'CONVERTED') expect(r.message.currency).toBe('AUD');
  });
});
```

- [ ] **Step 2: Implement `zai.adaptor.ts`**:

```ts
import { Injectable } from '@nestjs/common';
import { ZAI_CHANNEL } from '@stp/shared';
import type { ChannelAdaptor, ConversionResult } from '../../channel-adaptor';
import type { UnifiedDepositMessage } from '../../unified-deposit-message';
import {
  asRecord,
  bothOrNeither,
  describe,
  missingFields,
  optional,
  toDate,
  trimmed,
} from '../../adaptors/support/fields';
import { minorUnitsToDecimal } from '../../adaptors/support/money';

/**
 * Reads Zai's `transactions` webhook (https://developer.hellozai.com/docs/webhooks).
 *
 * Only a completed deposit is converted: `type = deposit` and `state = successful`. Everything
 * else Zai sends on the same URL (pending states, payments, virtual-account and PayID status
 * changes, the creation-time test message) is valid and not a deposit, so it is IGNORED and the
 * original is kept.
 *
 * Payer details are present only for an NPP deposit made by PayID. A deposit to a virtual
 * account's BSB and number, a direct credit and a BPAY deposit carry `payin_details: null` or no
 * such field; the sender then stays empty and the deposit waits for an operator. Zai's
 * supplementary-data API would fill the gap but is production-only and not used here.
 *
 * Amounts arrive in the smallest unit (`100` = $1.00). Turning that into a decimal string is a
 * change of format, not of value, and is the one case where an adaptor does more than trim.
 *
 * zai-1: first version.
 */
@Injectable()
export class ZaiAdaptor implements ChannelAdaptor {
  readonly channelCode = ZAI_CHANNEL;
  readonly adaptorVersion = 'zai-1';

  convert(payload: unknown): ConversionResult {
    const root = asRecord(payload);
    if (!root) return failed(`payload must be an object, got ${describe(payload)}`);

    if (!('transactions' in root)) {
      return { outcome: 'IGNORED', reason: 'not a transactions event' };
    }
    const tx = asRecord(root['transactions']);
    if (!tx) return failed(`transactions must be an object, got ${describe(root['transactions'])}`);

    const type = optional(tx['type']);
    if (type !== 'deposit') {
      return { outcome: 'IGNORED', reason: 'a transaction that is not a deposit' };
    }
    const state = optional(tx['state']);
    if (state === null) return failed('state is required');
    if (state !== 'successful') {
      return { outcome: 'IGNORED', reason: 'a deposit that is not successful yet' };
    }

    const id = trimmed(tx['id']);
    const currency = trimmed(tx['currency']);
    const createdAt = tx['created_at'];
    const missing = missingFields({
      id,
      currency,
      amount: tx['amount'],
      created_at: createdAt,
    });
    if (missing.length > 0) return failed(`required fields missing: ${missing.join(', ')}`);

    const amount = minorUnitsToDecimal(tx['amount'], currency);
    if (amount === null) {
      return failed(
        'amount must be a positive whole number of minor units in a currency this adaptor knows ' +
          `(got ${describe(tx['amount'])} and currency ${describe(tx['currency'])})`,
      );
    }
    const occurredAt = toDate(createdAt);
    if (!occurredAt) return failed(`created_at must be a date, got ${describe(createdAt)}`);

    const details = asRecord(tx['payin_details']);
    const [institution, account] = bothOrNeither(
      optional(details?.['debtor_bsb']),
      optional(details?.['debtor_account']),
    );

    const message: UnifiedDepositMessage = {
      rail: 'FIAT',
      providerTxnId: id,
      currency,
      amount,
      feeAmount: null,
      providerStatus: state,
      occurredAt,
      senderAccountName: optional(details?.['debtor_name']),
      senderInstitutionCode: institution,
      senderAccountNumber: account,
      reference: optional(details?.['remittance_information']),
      receivingAccount: optional(tx['account_id']),
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    };
    return { outcome: 'CONVERTED', message };
  }
}

const failed = (errorMessage: string): ConversionResult => ({
  outcome: 'PARSE_FAILED',
  errorMessage,
});
```

- [ ] **Step 3: Record the contract exception** — in `apps/api/src/modules/raw/channel-adaptor.ts`, replace rule 4 of the doc comment:

```ts
 * 4. **It does not change values.** Only trimming, and upper-casing `network` because the
 *    spec says to. Currency, asset and amount are stored exactly as the channel gave them.
```

with:

```ts
 * 4. **It does not change values.** Only trimming, and upper-casing `network` because the
 *    spec says to. Currency, asset and amount are stored exactly as the channel gave them.
 *    The one exception is a channel that states an amount in its currency's smallest unit
 *    (Zai: `100` = $1.00): writing that as a decimal string is a change of format, not of
 *    value, and is done with string arithmetic (`adaptors/support/money.ts`).
```

- [ ] **Step 4: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/modules/raw && pnpm exec prettier --check apps/api/src/modules/raw`
Expected: clean. If `eslint` flags the unused `_omitted` in the spec, rename it with the project's unused-variable pattern or restructure with `Object.fromEntries`.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/raw
git commit -m "feat(raw): ZaiAdaptor (zai-1)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Secret provider, ZaiConnector, registration

**Files:**

- Create: `apps/api/src/modules/raw/webhook-secrets.ts`
- Create: `apps/api/src/modules/raw/connectors/zai/zai.connector.ts`
- Create: `apps/api/src/modules/raw/connectors/zai/zai.connector.spec.ts`
- Modify: `apps/api/src/modules/raw/raw.module.ts`
- Modify: `apps/api/src/modules/raw/index.ts`

**Interfaces:**

- Consumes: `AppConfig.webhooks` (Task 1), `parseSignatureHeader`/`signZai`/`anySignatureMatches` (Task 5), `ZaiAdaptor` (Task 6), `ChannelConnector` (Task 4).
- Produces:
  - `const WEBHOOK_SECRETS = 'WEBHOOK_SECRETS'`
  - `interface WebhookSecretProvider { secretsFor(channelCode: string): readonly string[] }`
  - `class EnvWebhookSecretProvider implements WebhookSecretProvider` (constructed from `AppConfig`)
  - `class ZaiConnector implements ChannelConnector` — constructor `(adaptor: ZaiAdaptor, secrets: WebhookSecretProvider, config: Pick<AppConfig, 'webhooks'>)`

- [ ] **Step 1: Write the spec** — `zai.connector.spec.ts`:

```ts
import { createHash } from 'node:crypto';
import type { WebhookSecretProvider } from '../../webhook-secrets';
import { ZaiAdaptor } from './zai.adaptor';
import { ZaiConnector } from './zai.connector';
import { signZai } from './zai-signature';

const SECRET = 'zai-test-secret-0123456789abcdefghijkl';
const OLD_SECRET = 'zai-previous-secret-0123456789abcdefgh';
const NOW = new Date('2026-10-22T00:00:00.000Z');
const T = String(Math.floor(NOW.getTime() / 1000));

const secrets = (...values: string[]): WebhookSecretProvider => ({ secretsFor: () => values });
const connector = (provider: WebhookSecretProvider = secrets(SECRET)) =>
  new ZaiConnector(new ZaiAdaptor(), provider, {
    webhooks: { zaiSecret: null, toleranceSeconds: 300 },
  });

const body = Buffer.from(
  '{"transactions":{"id":"abc","state":"successful","debtor":"Zoë Nguyễn"}}',
  'utf8',
);
const request = (header: string | undefined, rawBody = body, receivedAt = NOW) => ({
  rawBody,
  headers: header === undefined ? {} : { 'webhooks-signature': header },
  receivedAt,
});

describe('ZaiConnector identity', () => {
  it('is the ZAI channel from the ZAI_WEBHOOK source, with the Zai adaptor', () => {
    const c = connector();
    expect(c.channelCode).toBe('ZAI');
    expect(c.sourceAddress).toBe('ZAI_WEBHOOK');
    expect(c.adaptor.adaptorVersion).toBe('zai-1');
  });
});

describe('ZaiConnector.authenticate', () => {
  it('accepts a correct signature, including over a multi-byte body', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({ ok: true });
  });

  it('accepts when any of several v values matches', () => {
    const header = `t=${T},v=bogus,v=${signZai(SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({ ok: true });
  });

  it('accepts a signature made with the previous key while both are configured', () => {
    const header = `t=${T},v=${signZai(OLD_SECRET, T, body)}`;
    expect(connector(secrets(SECRET, OLD_SECRET)).authenticate(request(header))).toEqual({
      ok: true,
    });
  });

  it('refuses a body that was changed after signing', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    const tampered = Buffer.from(body.toString('utf8').replace('abc', 'abd'), 'utf8');
    expect(connector().authenticate(request(header, tampered))).toEqual({
      ok: false,
      reason: 'BAD_SIGNATURE',
    });
  });

  it('refuses a signature made with another key', () => {
    const header = `t=${T},v=${signZai(OLD_SECRET, T, body)}`;
    expect(connector().authenticate(request(header))).toEqual({
      ok: false,
      reason: 'BAD_SIGNATURE',
    });
  });

  it('refuses a missing or malformed header', () => {
    expect(connector().authenticate(request(undefined))).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
    expect(connector().authenticate(request('nonsense'))).toEqual({
      ok: false,
      reason: 'MALFORMED',
    });
  });

  it('refuses a correct signature on a timestamp outside the tolerance', () => {
    const old = String(Number(T) - 301);
    const early = String(Number(T) + 301);
    expect(connector().authenticate(request(`t=${old},v=${signZai(SECRET, old, body)}`))).toEqual({
      ok: false,
      reason: 'STALE',
    });
    expect(
      connector().authenticate(request(`t=${early},v=${signZai(SECRET, early, body)}`)),
    ).toEqual({ ok: false, reason: 'STALE' });
  });

  it('accepts a timestamp exactly at the tolerance edge', () => {
    const edge = String(Number(T) - 300);
    expect(connector().authenticate(request(`t=${edge},v=${signZai(SECRET, edge, body)}`))).toEqual(
      { ok: true },
    );
  });

  it('answers NOT_CONFIGURED when there is no key, whatever the header says', () => {
    const header = `t=${T},v=${signZai(SECRET, T, body)}`;
    expect(connector(secrets()).authenticate(request(header))).toEqual({
      ok: false,
      reason: 'NOT_CONFIGURED',
    });
  });
});

describe('ZaiConnector.eventId', () => {
  const c = connector();

  it('is the transaction id and state', () => {
    expect(c.eventId({ transactions: { id: 'abc', state: 'successful' } }, body)).toBe(
      'abc:successful',
    );
  });

  it('is the same for a delivery repeated with a later updated_at', () => {
    const first = { transactions: { id: 'abc', state: 'successful', updated_at: '1' } };
    const again = { transactions: { id: 'abc', state: 'successful', updated_at: '2' } };
    expect(c.eventId(first, body)).toBe(c.eventId(again, body));
  });

  it('differs when the state differs', () => {
    expect(c.eventId({ transactions: { id: 'abc', state: 'pending' } }, body)).not.toBe(
      c.eventId({ transactions: { id: 'abc', state: 'successful' } }, body),
    );
  });

  it('falls back to a hash of the bytes when there is no transaction', () => {
    const raw = Buffer.from('{"message":"Zai callback test"}');
    const expected = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
    expect(c.eventId({ message: 'Zai callback test' }, raw)).toBe(expected);
    expect(expected).toBe(
      'sha256:2afff7c49fa0b01513ee8ab7f8ebc7cf56491d93cb37aa606d82e3e71de8ec56',
    );
  });

  it('falls back to the hash when the id or state is missing or not text', () => {
    const raw = Buffer.from('x');
    expect(c.eventId({ transactions: { id: 'abc' } }, raw)).toMatch(/^sha256:/);
    expect(c.eventId({ transactions: { id: 5, state: 'successful' } }, raw)).toMatch(/^sha256:/);
    expect(c.eventId(null, raw)).toMatch(/^sha256:/);
  });
});
```

- [ ] **Step 2: Implement `webhook-secrets.ts`**:

```ts
import { Inject, Injectable } from '@nestjs/common';
import { ZAI_CHANNEL } from '@stp/shared';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/** Injection token for the provider of webhook signing keys. */
export const WEBHOOK_SECRETS = 'WEBHOOK_SECRETS';

/**
 * Where a channel's webhook signing keys come from.
 *
 * An interface, not an environment lookup, because the keys will move into the database (sealed
 * with `SECRET_BOX_KEY`, with a current and a previous key while one is rotated out). The
 * connectors depend on this and not on where the keys live, so that move touches one class.
 */
export interface WebhookSecretProvider {
  /**
   * The keys a request may have been signed with, current first. Empty means the channel has no
   * key and must refuse webhooks rather than accept unsigned ones.
   */
  secretsFor(channelCode: string): readonly string[];
}

/** First implementation: keys from the environment (`ZAI_WEBHOOK_SECRET`). */
@Injectable()
export class EnvWebhookSecretProvider implements WebhookSecretProvider {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  secretsFor(channelCode: string): readonly string[] {
    if (channelCode === ZAI_CHANNEL && this.config.webhooks.zaiSecret) {
      return [this.config.webhooks.zaiSecret];
    }
    return [];
  }
}
```

- [ ] **Step 3: Implement `zai.connector.ts`**:

```ts
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ZAI_CHANNEL, ZAI_WEBHOOK_SOURCE } from '@stp/shared';
import { APP_CONFIG, type AppConfig } from '../../../../config/app-config';
import type { AuthResult, ChannelConnector, WebhookRequest } from '../../channel-connector';
import { optional, readPath } from '../../adaptors/support/fields';
import { WEBHOOK_SECRETS, type WebhookSecretProvider } from '../../webhook-secrets';
import { ZaiAdaptor } from './zai.adaptor';
import { anySignatureMatches, parseSignatureHeader, signZai } from './zai-signature';

/** Zai's webhooks: signature in `Webhooks-signature`, no event id of its own. */
@Injectable()
export class ZaiConnector implements ChannelConnector {
  readonly channelCode = ZAI_CHANNEL;
  /** Zai publishes no source IPs, so the source names the mechanism, not an address. */
  readonly sourceAddress = ZAI_WEBHOOK_SOURCE;

  private readonly toleranceSeconds: number;

  constructor(
    readonly adaptor: ZaiAdaptor,
    @Inject(WEBHOOK_SECRETS) private readonly secrets: WebhookSecretProvider,
    @Inject(APP_CONFIG) config: Pick<AppConfig, 'webhooks'>,
  ) {
    this.toleranceSeconds = config.webhooks.toleranceSeconds;
  }

  authenticate(req: WebhookRequest): AuthResult {
    const keys = this.secrets.secretsFor(this.channelCode);
    if (keys.length === 0) return { ok: false, reason: 'NOT_CONFIGURED' };

    const header = parseSignatureHeader(req.headers['webhooks-signature']);
    if (!header) return { ok: false, reason: 'MALFORMED' };

    // The timestamp string is signed as Zai sent it, so it is re-created from the number only
    // after the header parser has proved it is plain digits.
    const stamp = String(header.timestamp);
    const matches = keys.some((key) =>
      anySignatureMatches(signZai(key, stamp, req.rawBody), header.signatures),
    );
    if (!matches) return { ok: false, reason: 'BAD_SIGNATURE' };

    const skewSeconds = Math.abs(req.receivedAt.getTime() / 1000 - header.timestamp);
    if (skewSeconds > this.toleranceSeconds) return { ok: false, reason: 'STALE' };
    return { ok: true };
  }

  /**
   * Zai sends no event id and may deliver the same event several times over 24 hours, in any
   * order. A transaction's id and state identify the event: the same state again is the same
   * event, a new state is a new one. `updated_at` is deliberately not part of it, because a
   * retry can carry a later one.
   */
  eventId(payload: unknown, rawBody: Buffer): string {
    const id = optional(readPath(payload, ['transactions', 'id']));
    const state = optional(readPath(payload, ['transactions', 'state']));
    if (id !== null && state !== null) return `${id}:${state}`;
    return `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
  }
}
```

- [ ] **Step 4: Register in `raw.module.ts`** — add the imports and providers:

```ts
import { ZaiAdaptor } from './connectors/zai/zai.adaptor';
import { ZaiConnector } from './connectors/zai/zai.connector';
import { EnvWebhookSecretProvider, WEBHOOK_SECRETS } from './webhook-secrets';
```

In `providers`, add before `CHANNEL_CONNECTORS`:

```ts
    ZaiAdaptor,
    ZaiConnector,
    { provide: WEBHOOK_SECRETS, useClass: EnvWebhookSecretProvider },
```

and change the connectors factory to:

```ts
    {
      provide: CHANNEL_CONNECTORS,
      useFactory: (manual: ManualConnector, zai: ZaiConnector): readonly ChannelConnector[] => [
        manual,
        zai,
      ],
      inject: [ManualConnector, ZaiConnector],
    },
```

- [ ] **Step 5: Export** — add to `modules/raw/index.ts`:

```ts
export { WEBHOOK_SECRETS } from './webhook-secrets';
export type { WebhookSecretProvider } from './webhook-secrets';
```

- [ ] **Step 6: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/modules/raw && pnpm exec prettier --check apps/api/src/modules/raw`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/raw
git commit -m "feat(raw): Zai connector with env-backed signing keys

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: `@Webhook()` route marker, CSRF exemption, raw body, OpenAPI

**Files:**

- Modify: `apps/api/src/modules/auth/session.guard.ts`
- Modify: `apps/api/src/common/http/openapi.ts`
- Modify: `apps/api/src/main.ts`
- Modify: `apps/api/test/openapi.int-spec.ts`

**Interfaces:**

- Produces: `Webhook()` decorator and `WEBHOOK_ROUTE`, `WEBHOOK_OPENAPI_EXTENSION` constants exported from `session.guard.ts`. A `@Webhook()` handler needs no session and no `X-Requested-With`; the OpenAPI document marks it `security: []` and does not list the CSRF header for it. `NestFactory.create(AppModule, { rawBody: true })` makes `req.rawBody` a `Buffer` for JSON bodies.

- [ ] **Step 1: Add the marker to `session.guard.ts`** — after the `Public` constant:

```ts
/** Marks the routes that authenticate by a provider's signature instead of a session. */
export const WEBHOOK_ROUTE = 'stpWebhookRoute';

/** The OpenAPI extension `@Webhook()` sets, so the document leaves out the CSRF header for it. */
export const WEBHOOK_OPENAPI_EXTENSION = 'x-stp-webhook';

/**
 * A provider's push: no session cookie and no `X-Requested-With`.
 *
 * Both exist to defend a BROWSER session (a cross-site page making the user's browser act). A
 * provider's server sends neither a cookie nor a custom header, so neither can apply. The
 * credential is the signature, which the handler must check before it does anything else: using
 * this decorator without doing so makes the route open to anyone.
 */
export const Webhook = () =>
  applyDecorators(
    SetMetadata(WEBHOOK_ROUTE, true),
    SetMetadata(PUBLIC_ROUTE, true),
    ApiExtension(PUBLIC_OPENAPI_EXTENSION, true),
    ApiExtension(WEBHOOK_OPENAPI_EXTENSION, true),
  );
```

and in `canActivate`, replace the CSRF block:

```ts
    if (!CSRF_EXEMPT_METHODS.includes(req.method) && !req.header(CSRF_HEADER)) {
```

with:

```ts
    const isWebhook = this.reflector.getAllAndOverride<boolean>(WEBHOOK_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!isWebhook && !CSRF_EXEMPT_METHODS.includes(req.method) && !req.header(CSRF_HEADER)) {
```

(The long comment above that block stays; add one sentence: "A `@Webhook()` route is exempt from this check and only this check: see `Webhook`.")

- [ ] **Step 2: Teach the OpenAPI builder** — in `apps/api/src/common/http/openapi.ts`: add `WEBHOOK_OPENAPI_EXTENSION` to the import from `'../../modules/auth/session.guard'` (the same import that brings in `PUBLIC_OPENAPI_EXTENSION`), then in `applyAccessRules` replace

```ts
const { [PUBLIC_OPENAPI_EXTENSION]: isPublic, ...rest } = value as Operation;
```

with

```ts
const {
  [PUBLIC_OPENAPI_EXTENSION]: isPublic,
  [WEBHOOK_OPENAPI_EXTENSION]: isWebhook,
  ...rest
} = value as Operation;
```

and replace

```ts
      if (!CSRF_EXEMPT_METHODS.includes(method.toUpperCase())) {
```

with

```ts
      if (isWebhook !== true && !CSRF_EXEMPT_METHODS.includes(method.toUpperCase())) {
```

- [ ] **Step 3: Update the OpenAPI integration spec** — in `apps/api/test/openapi.int-spec.ts`:

Replace the expectation in `'marks exactly the routes that need no session as public'`:

```ts
expect(open).toEqual(['GET /healthz', 'GET /readyz', 'POST /api/v1/auth/login']);
```

with

```ts
expect(open).toEqual([
  'GET /healthz',
  'GET /readyz',
  'POST /api/v1/auth/login',
  'POST /api/v1/webhooks/{channel}',
]);
```

(adjust the preceding comment to say "three `@Public()` routes and the `@Webhook()` route"), and replace the body of `'says every write needs the X-Requested-With header, as SessionGuard does'` with:

```ts
    const writes = operations().filter(
      ({ route }) => !route.startsWith('GET ') && !route.includes('/api/v1/webhooks/'),
    );
    expect(writes.length).toBeGreaterThan(0);
    for (const { op } of writes) {
      expect(op.parameters).toContainEqual(
        expect.objectContaining({ name: 'X-Requested-With', in: 'header', required: true }),
      );
    }
  });

  it('does not ask a webhook to send X-Requested-With: a provider cannot', () => {
    const hooks = operations().filter(({ route }) => route.includes('/api/v1/webhooks/'));
    expect(hooks.length).toBeGreaterThan(0);
    for (const { op } of hooks) {
      expect(op.parameters ?? []).not.toContainEqual(
        expect.objectContaining({ name: 'X-Requested-With' }),
      );
    }
```

(the closing `});` of the original test stays after this last block).

- [ ] **Step 4: Ask Nest to keep the raw body** — in `apps/api/src/main.ts` change

```ts
const app = await NestFactory.create(AppModule);
```

to

```ts
// `rawBody`: a webhook signature covers the exact bytes received, which JSON parsing destroys.
const app = await NestFactory.create(AppModule, { rawBody: true });
```

Integration tests that build the app themselves must pass the same option (`moduleRef.createNestApplication({ rawBody: true })`); Task 9 does this for its own spec.

- [ ] **Step 5: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api && pnpm exec prettier --check apps/api/src apps/api/test`
Expected: clean. (`openapi.int-spec.ts` will fail until Task 9 adds the route; that is expected and noted in the hand-off.)

- [ ] **Step 6: Commit**

```bash
git add apps/api/src apps/api/test/openapi.int-spec.ts
git commit -m "feat(auth): @Webhook() routes authenticate by signature, not session or CSRF header

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Webhook endpoint

**Files:**

- Create: `apps/api/src/modules/webhooks/webhook-channel.repository.ts`
- Create: `apps/api/src/modules/webhooks/webhook-response.ts`
- Create: `apps/api/src/modules/webhooks/webhook.controller.ts`
- Create: `apps/api/src/modules/webhooks/webhooks.module.ts`
- Create: `apps/api/test/webhooks.int-spec.ts`
- Modify: `apps/api/src/app.module.ts`

**Interfaces:**

- Consumes: `ConnectorRegistry`, `IntakeService`, `Webhook`, `ApiError`, `requestIdOf`, `SYSTEM_USER_ID`, `withTx`, `DATABASE`.
- Produces: `POST /api/v1/webhooks/:channel` → `200 { outcome, rawMessageId? }`.

- [ ] **Step 1: Write the integration spec first** — `apps/api/test/webhooks.int-spec.ts`:

```ts
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { signZai } from '../src/modules/raw/connectors/zai/zai-signature';
import {
  closeTestDatabase,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueId,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

const SECRET = 'zai-int-test-secret-0123456789abcdefghijkl';
const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  process.env.ZAI_WEBHOOK_SECRET = SECRET;
  await requireDevSeed();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await app.init();
  server = app.getHttpServer();
});

afterAll(async () => {
  await app.close();
  await closeTestDatabase();
  delete process.env.ZAI_WEBHOOK_SECRET;
});

const nowSeconds = () => String(Math.floor(Date.now() / 1000));

/** A completed NPP deposit in the shape Zai documents. */
const deposit = (txnId: string, overrides: Record<string, unknown> = {}) => ({
  transactions: {
    id: txnId,
    created_at: new Date(Date.now() - 60_000).toISOString(),
    type: 'deposit',
    type_method: 'npp_payin',
    state: 'successful',
    account_id: 'wallet-1',
    account_type: 'wallet_account',
    amount: 12345,
    currency: 'AUD',
    debit_credit: 'credit',
    payin_details: {
      debtor_name: 'Zoë Nguyễn',
      debtor_bsb: '062-000',
      debtor_account: '10482231',
      remittance_information: 'INV-88',
    },
    ...overrides,
  },
});

/** Posts bytes exactly as given, signed the way Zai signs. */
function send(
  rawBody: string,
  opts: { channel?: string; secret?: string; t?: string; header?: string | null } = {},
) {
  const t = opts.t ?? nowSeconds();
  const header =
    opts.header === undefined
      ? `t=${t},v=${signZai(opts.secret ?? SECRET, t, Buffer.from(rawBody, 'utf8'))}`
      : opts.header;
  let req = request(server)
    .post(`/api/v1/webhooks/${opts.channel ?? 'zai'}`)
    .set('content-type', 'application/json');
  if (header !== null) req = req.set('webhooks-signature', header);
  return req.send(rawBody);
}

const rawRowsFor = (eventId: string) =>
  db
    .selectFrom('raw.raw_message')
    .select(['raw_message_id', 'adaptor_result', 'payload_text', 'source_address'])
    .where('channel_code', '=', 'ZAI')
    .where('event_id', '=', eventId)
    .execute();

const depositsFor = (providerTxnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['txn_id', 'amount', 'currency', 'status', 'sender_account_name', 'wc_reason'])
    .where('channel_code', '=', 'ZAI')
    .where('provider_txn_id', '=', providerTxnId)
    .execute();

describe('POST /api/v1/webhooks/zai: a signed deposit', () => {
  it('stores the original bytes and creates one NEW deposit, with no session and no CSRF header', async () => {
    const id = uniqueId('zai-ok');
    const body = JSON.stringify(deposit(id));
    const res = await send(body).expect(200);
    expect(res.body.outcome).toBe('CONVERTED');

    const raw = await rawRowsFor(`${id}:successful`);
    expect(raw).toHaveLength(1);
    // Byte for byte, including the multi-byte characters.
    expect(raw[0]?.payload_text).toBe(body);
    expect(raw[0]?.source_address).toBe('ZAI_WEBHOOK');
    expect(raw[0]?.adaptor_result).toBe('CONVERTED');

    const deposits = await depositsFor(id);
    expect(deposits).toHaveLength(1);
    expect(deposits[0]).toMatchObject({
      amount: '123.450000000000000000',
      currency: 'AUD',
      status: 'NEW',
      sender_account_name: 'Zoë Nguyễn',
    });
  });

  it('answers a replay with 200 DUPLICATE and creates nothing more', async () => {
    const id = uniqueId('zai-replay');
    const body = JSON.stringify(deposit(id));
    await send(body).expect(200);
    const again = await send(body).expect(200);
    expect(again.body.outcome).toBe('DUPLICATE');
    expect(await rawRowsFor(`${id}:successful`)).toHaveLength(1);
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('treats a retry carrying a later updated_at as the same event', async () => {
    const id = uniqueId('zai-retry');
    await send(JSON.stringify(deposit(id, { updated_at: '2026-10-22T00:00:01.000Z' }))).expect(200);
    const retry = await send(
      JSON.stringify(deposit(id, { updated_at: '2026-10-22T00:00:09.000Z' })),
    ).expect(200);
    expect(retry.body.outcome).toBe('DUPLICATE');
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('survives two identical deliveries arriving at the same moment', async () => {
    const id = uniqueId('zai-race');
    const body = JSON.stringify(deposit(id));
    const [a, b] = await Promise.all([send(body), send(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await rawRowsFor(`${id}:successful`)).toHaveLength(1);
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('keeps a deposit with no payer details and sends it to Waiting Confirm later', async () => {
    const id = uniqueId('zai-nopayer');
    await send(JSON.stringify(deposit(id, { payin_details: null }))).expect(200);
    const rows = await depositsFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sender_account_name).toBeNull();
  });
});

describe('POST /api/v1/webhooks/zai: what is stored without being a deposit', () => {
  it('keeps a non-successful state as IGNORED and creates no deposit', async () => {
    const id = uniqueId('zai-pending');
    const res = await send(JSON.stringify(deposit(id, { state: 'pending' }))).expect(200);
    expect(res.body.outcome).toBe('IGNORED');
    const raw = await rawRowsFor(`${id}:pending`);
    expect(raw).toHaveLength(1);
    expect(raw[0]?.adaptor_result).toBe('IGNORED');
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('keeps the creation-time test message, once, however often it is sent', async () => {
    const body = JSON.stringify({ message: 'Zai callback test' });
    const first = await send(body).expect(200);
    const again = await send(body).expect(200);
    expect(first.body.outcome === 'IGNORED' || first.body.outcome === 'DUPLICATE').toBe(true);
    expect(again.body.outcome).toBe('DUPLICATE');
  });

  it('records an unreadable deposit as a parse failure and still answers 200', async () => {
    const id = uniqueId('zai-bad-amount');
    const res = await send(JSON.stringify(deposit(id, { amount: 1.5 }))).expect(200);
    expect(res.body.outcome).toBe('PARSE_FAILED');
    const raw = await rawRowsFor(`${id}:successful`);
    expect(raw[0]?.adaptor_result).toBe('PARSE_FAILED');
    expect(await depositsFor(id)).toHaveLength(0);
  });
});

describe('POST /api/v1/webhooks/zai: what is refused and not stored', () => {
  const rowsBefore = () =>
    db
      .selectFrom('raw.raw_message')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('channel_code', '=', 'ZAI')
      .executeTakeFirstOrThrow()
      .then((r) => Number(r.n));

  it.each([
    ['a wrong key', { secret: 'a-different-secret-0123456789abcdefghijkl' }],
    ['a missing header', { header: null }],
    ['a malformed header', { header: 'nonsense' }],
    ['an old timestamp', { t: String(Math.floor(Date.now() / 1000) - 3600) }],
  ])('401 for %s, and nothing is stored', async (_label, opts) => {
    const before = await rowsBefore();
    const id = uniqueId('zai-refused');
    await send(JSON.stringify(deposit(id)), opts).expect(401);
    expect(await rowsBefore()).toBe(before);
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('401 for a body changed after signing', async () => {
    const id = uniqueId('zai-tamper');
    const body = JSON.stringify(deposit(id));
    const t = nowSeconds();
    const header = `t=${t},v=${signZai(SECRET, t, Buffer.from(body))}`;
    await send(body.replace('12345', '99999'), { header }).expect(401);
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('400 for a correctly signed body that is not JSON, and nothing is stored', async () => {
    const before = await rowsBefore();
    await send('this is not json').expect(400);
    expect(await rowsBefore()).toBe(before);
  });

  it('404 for a channel that has no connector', async () => {
    await send('{}', { channel: 'nosuchchannel' }).expect(404);
  });

  it('401 for /webhooks/manual: manual entries never arrive that way', async () => {
    await send('{}', { channel: 'manual' }).expect(401);
  });

  it('403 when the channel is disabled, and nothing is stored', async () => {
    await db
      .updateTable('stp.channel')
      .set({ status: 'DISABLED' })
      .where('channel_code', '=', 'ZAI')
      .execute();
    try {
      const id = uniqueId('zai-disabled');
      await send(JSON.stringify(deposit(id))).expect(403);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await db
        .updateTable('stp.channel')
        .set({ status: 'ACTIVE' })
        .where('channel_code', '=', 'ZAI')
        .execute();
    }
  });

  it('403 when the source is disabled, and nothing is stored', async () => {
    await db
      .updateTable('stp.channel_source')
      .set({ status: 'DISABLED' })
      .where('channel_code', '=', 'ZAI')
      .execute();
    try {
      const id = uniqueId('zai-source-off');
      await send(JSON.stringify(deposit(id))).expect(403);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await db
        .updateTable('stp.channel_source')
        .set({ status: 'ACTIVE' })
        .where('channel_code', '=', 'ZAI')
        .execute();
    }
  });
});

describe('POST /api/v1/webhooks/zai: no key configured', () => {
  it('503, whatever the signature, and nothing is stored', async () => {
    const saved = process.env.ZAI_WEBHOOK_SECRET;
    delete process.env.ZAI_WEBHOOK_SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const unconfigured = moduleRef.createNestApplication({ rawBody: true });
    configureApp(unconfigured);
    await unconfigured.init();
    try {
      const id = uniqueId('zai-nokey');
      const body = JSON.stringify(deposit(id));
      const t = nowSeconds();
      await request(unconfigured.getHttpServer())
        .post('/api/v1/webhooks/zai')
        .set('content-type', 'application/json')
        .set('webhooks-signature', `t=${t},v=${signZai(SECRET, t, Buffer.from(body))}`)
        .send(body)
        .expect(503);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await unconfigured.close();
      process.env.ZAI_WEBHOOK_SECRET = saved;
    }
  });
});
```

- [ ] **Step 2: Channel status query** — `webhook-channel.repository.ts`:

```ts
import type { Queryable } from '../../common/db/db';

/**
 * Is this channel, and this source of it, switched on?
 *
 * `stp.channel.status` and `stp.channel_source.status` are what an administrator flips to stop a
 * channel without a deploy. Checked after the signature, so an unauthenticated request cannot
 * make the database do work.
 */
export async function isChannelSourceActive(
  db: Queryable,
  channelCode: string,
  sourceAddress: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('stp.channel as c')
    .innerJoin('stp.channel_source as s', 's.channel_code', 'c.channel_code')
    .select('c.channel_code')
    .where('c.channel_code', '=', channelCode)
    .where('s.source_address', '=', sourceAddress)
    .where('c.status', '=', 'ACTIVE')
    .where('s.status', '=', 'ACTIVE')
    .executeTakeFirst();
  return row !== undefined;
}
```

- [ ] **Step 3: Response type** — `webhook-response.ts`:

```ts
import { ApiProperty } from '@nestjs/swagger';

/** What a provider is told. Deliberately small: nothing here helps someone probing the endpoint. */
export class WebhookAck {
  @ApiProperty({
    description:
      'What was done with the message. `CONVERTED`: a deposit was created. `DUPLICATE`: already ' +
      'received, nothing done. `IGNORED`: stored, not a completed deposit. `PARSE_FAILED`: stored, ' +
      'could not be read; an operator will look. `ALREADY_PROCESSED`: the transaction is already ' +
      'on record.',
    enum: ['CONVERTED', 'DUPLICATE', 'IGNORED', 'PARSE_FAILED', 'ALREADY_PROCESSED'],
  })
  outcome!: 'CONVERTED' | 'DUPLICATE' | 'IGNORED' | 'PARSE_FAILED' | 'ALREADY_PROCESSED';

  @ApiProperty({
    required: false,
    description: 'The stored original, when one was stored. A bigint, carried as text.',
  })
  rawMessageId?: string;
}
```

- [ ] **Step 4: The controller** — `webhook.controller.ts`:

```ts
import {
  Controller,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { DATABASE, SYSTEM_USER_ID, type Database } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { requestIdOf } from '../../common/http/request-id.middleware';
import { Webhook } from '../auth/session.guard';
import { ConnectorRegistry, IntakeService } from '../raw';
import { isChannelSourceActive } from './webhook-channel.repository';
import { WebhookAck } from './webhook-response';

/** Errors that mean "this deposit is already on record" rather than "this message is bad". */
const ALREADY_ON_RECORD = new Set(['DUPLICATE_TRANSACTION_ID', 'DUPLICATE_TX_HASH']);

/**
 * The one endpoint every webhook channel shares.
 *
 * The order is the point: pick the connector, check the signature, and only then touch the
 * database. A forged request is refused before it can cost a query, and nothing it carries is
 * stored. After that the message goes through the same `IntakeService` as a manual entry, so a
 * webhook deposit and a typed one are indistinguishable downstream.
 *
 * Answers 200 for every message that was understood, including ones that could not be read
 * (`PARSE_FAILED`): a provider retries on any other answer, and retrying an unreadable message
 * cannot fix it. It is recorded for an operator instead. A genuine failure on our side answers
 * 500 so the provider does retry; the event id makes that retry safe.
 */
@ApiTags('Webhooks')
@Controller('api/v1/webhooks')
export class WebhookController {
  private readonly log = new Logger(WebhookController.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ConnectorRegistry,
    private readonly intake: IntakeService,
  ) {}

  @Webhook()
  @Post(':channel')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'receiveWebhook',
    summary: 'Receive a provider webhook',
    description:
      "Called by a payment provider, not by the console. Authenticated by the provider's " +
      'signature (for Zai, the `Webhooks-signature` header), not by a session. The original body ' +
      'is stored byte for byte, and a message already received is acknowledged without being ' +
      'processed again.\n\n' +
      '`401` bad, missing or stale signature (nothing is stored). `403 CHANNEL_DISABLED` the ' +
      'channel or its source is switched off. `404` no such channel. `503` the channel has no ' +
      'signing key configured.',
  })
  @ApiParam({ name: 'channel', example: 'zai', description: 'The channel code, in lower case.' })
  @ApiOkResponse({ type: WebhookAck })
  async receive(
    @Param('channel') channel: string,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<WebhookAck> {
    // Taken first: a transaction's `now()` is its start time, not this moment (see `StoreRawMessageInput`).
    const receivedAt = new Date();

    const connector = this.registry.get(channel.toUpperCase());
    if (!connector) throw new ApiError(404, 'UNKNOWN_CHANNEL', 'No such channel.');

    const rawBody = req.rawBody;
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      headers[name] = Array.isArray(value) ? value.join(',') : value;
    }

    const auth = connector.authenticate({
      rawBody: rawBody ?? Buffer.alloc(0),
      headers,
      receivedAt,
    });
    if (!auth.ok) {
      if (auth.reason === 'NOT_CONFIGURED') {
        this.log.error(`webhook for ${connector.channelCode} refused: no signing key configured`);
        throw new ApiError(503, 'WEBHOOK_NOT_CONFIGURED', 'This channel is not set up to receive.');
      }
      // The reason goes to the log, never to the caller: it would tell a forger what to fix.
      this.log.warn(
        `webhook for ${connector.channelCode} refused (${auth.reason}), request ${requestIdOf(req)}`,
      );
      throw new ApiError(401, 'WEBHOOK_UNAUTHENTICATED', 'The request could not be authenticated.');
    }

    if (!(await isChannelSourceActive(this.db, connector.channelCode, connector.sourceAddress))) {
      throw new ApiError(403, 'CHANNEL_DISABLED', 'This channel is switched off.');
    }

    const payloadText = rawBody ? rawBody.toString('utf8') : '';
    let payload: unknown;
    try {
      payload = JSON.parse(payloadText);
    } catch {
      throw new ApiError(400, 'BODY_NOT_JSON', 'The request body is not JSON.');
    }

    const requestId = requestIdOf(req);
    try {
      const result = await withTx(this.db, (tx) =>
        this.intake.receive(
          tx,
          {
            channelCode: connector.channelCode,
            sourceAddress: connector.sourceAddress,
            eventId: connector.eventId(payload, rawBody ?? Buffer.alloc(0)),
            receivedAt,
            payloadText,
            payload,
          },
          { userId: SYSTEM_USER_ID, requestId },
        ),
      );
      return { outcome: result.outcome, rawMessageId: result.rawMessageId };
    } catch (e) {
      if (e instanceof ApiError && ALREADY_ON_RECORD.has(e.code)) {
        // The deposit is already the record of this transaction (`CLAUDE.md`: a duplicate stores
        // nothing). Acknowledge so the provider stops retrying.
        this.log.warn(`webhook ${connector.channelCode}: ${e.code}, request ${requestId}`);
        return { outcome: 'ALREADY_PROCESSED' };
      }
      throw e;
    }
  }
}
```

- [ ] **Step 5: The module** — `webhooks.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { RawModule } from '../raw';
import { WebhookController } from './webhook.controller';

/** The shared webhook endpoint. Channels register their connector in `RawModule`. */
@Module({
  imports: [RawModule],
  controllers: [WebhookController],
})
export class WebhooksModule {}
```

and in `apps/api/src/app.module.ts` add `import { WebhooksModule } from './modules/webhooks/webhooks.module';` and `WebhooksModule,` after `RawModule,` in `imports`.

- [ ] **Step 6: Check two assumptions before moving on**

1. `SYSTEM_USER_ID` and `DATABASE` are exported from `apps/api/src/common/db/db.ts` (they are imported that way in `create-admin.ts`).
2. `IntakeService.receive` for a duplicate `(source_address, event_id)` returns `DUPLICATE` rather than throwing, including under concurrency: read `RawMessageService.store` / `raw-message.repository.ts` for `ON CONFLICT` on `uq_raw_message_source_event`. If the concurrent case can raise a unique violation instead, map it in the controller's `catch` by treating `e instanceof ApiError && e.code` of the raw duplicate as `{ outcome: 'DUPLICATE' }`. Do not change `RawMessageService`.

- [ ] **Step 7: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api && pnpm exec prettier --write apps/api/test/webhooks.int-spec.ts apps/api/src/modules/webhooks && pnpm exec prettier --check apps/api`
Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add apps/api
git commit -m "feat(webhooks): shared webhook endpoint with signature check, dedupe and tests

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Zai pre-live setup script

**Files:**

- Create: `apps/api/src/scripts/zai-prelive-setup.ts`
- Create: `apps/api/src/scripts/zai-prelive-setup.spec.ts`
- Create: `scripts/zai-prelive-setup.sh`
- Modify: `package.json` (root)

**Interfaces:**

- Produces: `pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai [--apply]`. Default is a dry run that prints the requests with secrets masked; `--apply` sends them. Exports `buildPlan`, `mask` for the spec.

Zai calls (verified against Zai's published specs, 2026-10-22):

| Step   | Call                                                                                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| token  | `POST {STP_ZAI_AUTH_URL or https://au-0000.sandbox.auth.assemblypay.com/tokens}` body `{ grant_type: 'client_credentials', client_id, client_secret, scope }` → `{ access_token, expires_in, token_type }` |
| key    | `POST {STP_ZAI_API_URL or https://sandbox.au-0000.api.assemblypay.com}/webhooks/secret_key` body `{ secret_key }`, bearer                                                                                  |
| list   | `GET {API}/webhooks` (bearer) — find an existing `transactions` webhook                                                                                                                                    |
| create | `POST {API}/webhooks` body `{ url, object_type: 'transactions', enabled: true }`                                                                                                                           |
| update | `PATCH {API}/webhooks/{id}` body `{ url, enabled: true }` — when one exists (Zai allows one enabled webhook per object type; an ngrok URL changes each run)                                                |

- [ ] **Step 1: Write the spec** — `zai-prelive-setup.spec.ts`:

```ts
import { buildPlan, mask, DEFAULT_API_URL, DEFAULT_AUTH_URL } from './zai-prelive-setup';

const env = {
  STP_ZAI_CLIENT_ID: 'client-id-value',
  STP_ZAI_CLIENT_SECRET: 'client-secret-value',
  STP_ZAI_SCOPE: 'scope-value',
  STP_ZAI_WEBHOOK_SECRET: 'zai-test-secret-0123456789abcdefghijkl',
};

describe('buildPlan', () => {
  it('uses the pre-live addresses by default', () => {
    const plan = buildPlan(env, 'https://example.ngrok.app/api/v1/webhooks/zai');
    expect(plan.authUrl).toBe(DEFAULT_AUTH_URL);
    expect(plan.apiUrl).toBe(DEFAULT_API_URL);
    expect(DEFAULT_AUTH_URL).toBe('https://au-0000.sandbox.auth.assemblypay.com/tokens');
    expect(DEFAULT_API_URL).toBe('https://sandbox.au-0000.api.assemblypay.com');
  });

  it('names every missing variable and never a value', () => {
    expect(() => buildPlan({ STP_ZAI_CLIENT_ID: 'x' }, 'https://h/api/v1/webhooks/zai')).toThrow(
      /STP_ZAI_CLIENT_SECRET.*STP_ZAI_SCOPE.*STP_ZAI_WEBHOOK_SECRET/,
    );
  });

  it('refuses a non-https webhook URL or one that is not the zai route', () => {
    expect(() => buildPlan(env, 'http://h/api/v1/webhooks/zai')).toThrow(/https/);
    expect(() => buildPlan(env, 'https://h/other')).toThrow(/webhooks\/zai/);
  });

  it('refuses a signing key under 32 characters', () => {
    expect(() =>
      buildPlan({ ...env, STP_ZAI_WEBHOOK_SECRET: 'short' }, 'https://h/api/v1/webhooks/zai'),
    ).toThrow(/32/);
  });
});

describe('mask', () => {
  it('hides every secret value in a printed request', () => {
    const printed = JSON.stringify(
      mask({
        grant_type: 'client_credentials',
        client_id: 'client-id-value',
        client_secret: 'client-secret-value',
        scope: 'scope-value',
        secret_key: 'zai-test-secret-0123456789abcdefghijkl',
        access_token: 'tok',
        url: 'https://h',
      }),
    );
    expect(printed).not.toContain('client-secret-value');
    expect(printed).not.toContain('zai-test-secret');
    expect(printed).not.toContain('tok"');
    expect(printed).toContain('client_credentials');
    expect(printed).toContain('https://h');
  });
});
```

- [ ] **Step 2: Implement the script** — `zai-prelive-setup.ts`:

```ts
/**
 * Registers our webhook with Zai's pre-live environment.
 *
 *     pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai          (dry run)
 *     pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai --apply  (sends)
 *
 * Reads STP_ZAI_* from the environment (the wrapper script loads them from the repo-root .env).
 * Prints what it is doing and the status of each call; never a token, key or credential.
 * A development tool, not part of the service.
 */

export const DEFAULT_AUTH_URL = 'https://au-0000.sandbox.auth.assemblypay.com/tokens';
export const DEFAULT_API_URL = 'https://sandbox.au-0000.api.assemblypay.com';

const REQUIRED = [
  'STP_ZAI_CLIENT_ID',
  'STP_ZAI_CLIENT_SECRET',
  'STP_ZAI_SCOPE',
  'STP_ZAI_WEBHOOK_SECRET',
] as const;

const SECRET_FIELDS = new Set([
  'client_id',
  'client_secret',
  'scope',
  'secret_key',
  'access_token',
]);

export interface Plan {
  readonly authUrl: string;
  readonly apiUrl: string;
  readonly webhookUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope: string;
  readonly signingKey: string;
}

export function buildPlan(
  env: Readonly<Record<string, string | undefined>>,
  webhookUrl: string,
): Plan {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());
  if (missing.length > 0) throw new Error(`missing in the environment: ${missing.join(', ')}`);
  if (!webhookUrl.startsWith('https://')) throw new Error('--webhook-url must start with https://');
  if (!webhookUrl.endsWith('/api/v1/webhooks/zai')) {
    throw new Error('--webhook-url must end with /api/v1/webhooks/zai');
  }
  const signingKey = env['STP_ZAI_WEBHOOK_SECRET']!.trim();
  if (!/^[\x20-\x7e]{32,}$/.test(signingKey)) {
    throw new Error('STP_ZAI_WEBHOOK_SECRET must be at least 32 printable ASCII characters');
  }
  return {
    authUrl: env['STP_ZAI_AUTH_URL']?.trim() || DEFAULT_AUTH_URL,
    apiUrl: (env['STP_ZAI_API_URL']?.trim() || DEFAULT_API_URL).replace(/\/+$/, ''),
    webhookUrl,
    clientId: env['STP_ZAI_CLIENT_ID']!.trim(),
    clientSecret: env['STP_ZAI_CLIENT_SECRET']!.trim(),
    scope: env['STP_ZAI_SCOPE']!.trim(),
    signingKey,
  };
}

/** A copy of a request body that is safe to print. */
export function mask(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [k, SECRET_FIELDS.has(k) ? '********' : v]),
  );
}

async function call(
  apply: boolean,
  label: string,
  method: string,
  url: string,
  body: Record<string, unknown> | undefined,
  token?: string,
): Promise<{ status: number; json: unknown } | null> {
  console.log(`${label}: ${method} ${url}`);
  if (body) console.log(`  body: ${JSON.stringify(mask(body))}`);
  if (!apply) return null;
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json: unknown = await res.json().catch(() => null);
  console.log(`  -> ${res.status}`);
  return { status: res.status, json };
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

export async function main(argv: readonly string[]): Promise<void> {
  const at = argv.indexOf('--webhook-url');
  const webhookUrl = at >= 0 ? (argv[at + 1] ?? '') : '';
  const apply = argv.includes('--apply');
  const plan = buildPlan(process.env, webhookUrl);
  console.log(apply ? 'APPLY: sending to Zai pre-live' : 'DRY RUN: nothing is sent (add --apply)');

  const tokenRes = await call(apply, '1 token', 'POST', plan.authUrl, {
    grant_type: 'client_credentials',
    client_id: plan.clientId,
    client_secret: plan.clientSecret,
    scope: plan.scope,
  });
  const token = apply ? field(tokenRes?.json, 'access_token') : 'dry-run';
  if (apply && (tokenRes?.status !== 200 || typeof token !== 'string')) {
    throw new Error('could not get a token; check the credentials and STP_ZAI_AUTH_URL');
  }
  const bearer = String(token);

  const key = await call(
    apply,
    '2 signing key',
    'POST',
    `${plan.apiUrl}/webhooks/secret_key`,
    {
      secret_key: plan.signingKey,
    },
    bearer,
  );
  if (apply && (key?.status ?? 0) >= 300) throw new Error('Zai refused the signing key');

  const list = await call(
    apply,
    '3 existing webhooks',
    'GET',
    `${plan.apiUrl}/webhooks`,
    undefined,
    bearer,
  );
  const existing = apply ? findTransactionsWebhook(list?.json) : null;
  if (apply && list && list.status < 300 && existing === undefined) {
    const shape = list.json && typeof list.json === 'object' ? Object.keys(list.json) : [];
    throw new Error(`unexpected list response; top-level keys: ${shape.join(', ') || '(none)'}`);
  }

  if (existing) {
    await call(
      apply,
      `4 update webhook ${existing}`,
      'PATCH',
      `${plan.apiUrl}/webhooks/${existing}`,
      {
        url: plan.webhookUrl,
        enabled: true,
      },
      bearer,
    );
  } else {
    await call(
      apply,
      '4 create webhook',
      'POST',
      `${plan.apiUrl}/webhooks`,
      {
        url: plan.webhookUrl,
        object_type: 'transactions',
        enabled: true,
      },
      bearer,
    );
  }
  console.log('done');
}

/** The id of the existing `transactions` webhook, `null` if there is none, `undefined` if the response is not understood. */
function findTransactionsWebhook(json: unknown): string | null | undefined {
  const list = Array.isArray(json) ? json : (field(json, 'webhooks') ?? field(json, 'data'));
  if (!Array.isArray(list)) return undefined;
  for (const item of list) {
    if (field(item, 'object_type') === 'transactions' && typeof field(item, 'id') === 'string') {
      return field(item, 'id') as string;
    }
  }
  return null;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
    process.exit(1);
  });
}
```

- [ ] **Step 3: The wrapper** — `scripts/zai-prelive-setup.sh`:

```bash
#!/usr/bin/env bash
# Registers the STP webhook with Zai's pre-live environment. See apps/api/src/scripts/zai-prelive-setup.ts.
#
#   pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai          dry run
#   pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai --apply  sends
#
# The credentials are read line by line from the repo-root .env (as dev-api.sh does), so the old
# system's settings in that file are not loaded. Nothing is printed.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STP_DIR="$REPO_ROOT/stp"

if [[ -f "$REPO_ROOT/.env" ]]; then
  while IFS='=' read -r key value; do
    value="${value%$'\r'}"
    case "$key" in
      STP_ZAI_CLIENT_ID|STP_ZAI_CLIENT_SECRET|STP_ZAI_SCOPE|STP_ZAI_AUTH_URL|STP_ZAI_API_URL|STP_ZAI_WEBHOOK_SECRET)
        export "$key=$value" ;;
    esac
  done < "$REPO_ROOT/.env"
fi

cd "$STP_DIR"
pnpm --filter @stp/api build >/dev/null
exec node apps/api/dist/scripts/zai-prelive-setup.js "$@"
```

Make it executable is unnecessary (invoked with `bash`). Add to root `package.json` scripts:

```json
    "zai:prelive-setup": "bash scripts/zai-prelive-setup.sh",
```

(after the `"secret:key"` line, keeping the JSON valid).

- [ ] **Step 4: Verify statically**

Run: `pnpm --filter @stp/api exec tsc --noEmit && pnpm exec eslint apps/api/src/scripts && pnpm exec prettier --write apps/api/src/scripts/zai-prelive-setup.ts apps/api/src/scripts/zai-prelive-setup.spec.ts && pnpm exec prettier --check apps/api package.json`
Expected: clean. Do **not** run the script with `--apply` here; the dry run needs the user's `.env` values and is part of Task 12's hand-off.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/scripts scripts/zai-prelive-setup.sh package.json
git commit -m "feat(scripts): register the webhook with Zai pre-live (dry run by default)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Documentation, OpenAPI, final checks

**Files:**

- Modify: `docs/superpowers/specs/2026-10-22-zai-webhook-channel-design.md` (order note)
- Modify: `docs/PROJECT_OVERVIEW.md` (channels, connector contract, migration 19, env vars)
- Regenerate: `docs/openapi.json`, `docs/openapi.yaml`

- [ ] **Step 1: Spec order note** — in the spec's section 5, step 3/2, state that authentication runs before the channel/source status check (so an unauthenticated request cannot cause a database query). Change the first sentence of step 2 and add to step 3 accordingly; keep the response table.

- [ ] **Step 2: `PROJECT_OVERVIEW.md`** — find the section on the `ChannelAdaptor` contract (§5.7, "新增渠道时必须守住的 4 条") and add after it a short Chinese subsection "渠道连接器（ChannelConnector）": the three parts (`authenticate`, `eventId`, `adaptor`), the registry (`CHANNEL_CONNECTORS`), the shared webhook endpoint `POST /api/v1/webhooks/:channel` and its response rules, the Zai specifics (header, algorithm, tolerance, event id, mapping, no-payer paths), the `@Webhook()` exemption, and the env vars `STP_ZAI_WEBHOOK_SECRET`, `STP_WEBHOOK_TOLERANCE_SECONDS`. Add migration 19 (`20261022000019_zai_channel`) to the migration list. Functional wording only, no rationale paragraphs.

- [ ] **Step 3: Regenerate the API documents**

Run: `pnpm api:openapi`
Expected: rebuilds and rewrites `docs/openapi.json` and `docs/openapi.yaml`; the diff shows `POST /api/v1/webhooks/{channel}` with `security: []` and no `X-Requested-With` parameter.

- [ ] **Step 4: Full static pass**

Run: `pnpm typecheck && pnpm lint && pnpm exec prettier --check . && pnpm build`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add docs
git commit -m "docs: channel connector, Zai webhook, regenerated OpenAPI

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 6: Hand-off to the user** (no commands run on their behalf). Give them:

1. Tests to run, in this order:
   `pnpm --filter @stp/api test` (all unit specs: config, fields, money, connector registry, signature, adaptor, connector, setup script);
   `pnpm test:int` (needs the test database; includes `webhooks.int-spec.ts` and the updated `openapi.int-spec.ts`).
2. Pre-live steps, in order:
   a. Fill `STP_ZAI_CLIENT_ID`, `STP_ZAI_CLIENT_SECRET`, `STP_ZAI_SCOPE` in `/Users/guannanruan/balance_ops_service/.env`; generate `STP_ZAI_WEBHOOK_SECRET` with `openssl rand -base64 48` and put it there too.
   b. `pnpm db:migrate` (already applied by Task 2; run again only on another machine).
   c. Start the API: `pnpm dev:api`. Start the tunnel to port 3100 with the ngrok already configured one level up.
   d. `pnpm zai:prelive-setup -- --webhook-url https://<ngrok-host>/api/v1/webhooks/zai` (dry run), then add `--apply`. Zai sends `{ "message": "Zai callback test" }` while creating the webhook; **if creation fails with a signature error, the test message is unsigned and needs a decision** (spec §8, point 1).
   e. In Zai's pre-live: create a user, wallet and virtual account (needs Virtual Accounts enabled for the platform; `Verify User (Prelive Only)` helps), then simulate an NPP payin: `POST https://int-npp-master.platforms.prelive.assemblypayments.com/npp/receive-request` with `{ "amount": <cents>, "vaId": "<BSB+account>" }`.
   f. Expected: a `ZAI` raw message, a `deposit_transaction` row in `NEW` (then `WAITING_CONFIRM` with `NO_CUSTOMER_MATCH` after the next match run, because that path has no payer details). Replay by re-sending the same Zai event: `DUPLICATE`, still one deposit.
   g. Save the captured webhook body (values redacted) as the fixture for `zai-1` and replace the documented samples in `zai.adaptor.spec.ts`.
3. Open items from the spec: unsigned test message (above); `/webhooks` vs `/callbacks` API; no documented Direct Credit simulation in pre-live.

---

## Self-review

**Spec coverage**

| Spec item                                                                                                       | Task                                                           |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| §1.1 shared webhook pipeline, `@Webhook()`, raw bytes, response policy                                          | 8, 9                                                           |
| §1.2 connector framework + helpers                                                                              | 3, 4                                                           |
| §1.3 Zai connector                                                                                              | 5, 6, 7                                                        |
| §1.4 migration                                                                                                  | 2                                                              |
| §1.5 dev script                                                                                                 | 10                                                             |
| §4 connector interface, registry replaces separate registration, MANUAL as connector, `IntakeService` unchanged | 4 (derived `CHANNEL_ADAPTORS` keeps the constructor signature) |
| §4.1 secret provider interface, env implementation                                                              | 7                                                              |
| §5 steps 1–6                                                                                                    | 8, 9                                                           |
| §6.1–6.3 verifier, event id, adaptor mapping                                                                    | 5, 6, 7                                                        |
| §7 shared tools                                                                                                 | 3                                                              |
| §8 pre-live procedure and open points                                                                           | 10, 11 hand-off                                                |
| §10 migration                                                                                                   | 2                                                              |
| §11 tests                                                                                                       | tests in 1, 3, 4, 5, 6, 7, 9, 10                               |
| Config (`STP_ZAI_WEBHOOK_SECRET`, tolerance)                                                                    | 1                                                              |

One deliberate difference from the spec's step order: authentication now runs **before** the channel/source status check, so a forged request cannot cost a database query; Task 11 Step 1 updates the spec to say so.

**Placeholder scan:** none; every code step is complete. The two "check before moving on" items in Task 9 Step 6 are verification steps with a stated action for each outcome.

**Type consistency:** `ChannelConnector` (`channelCode`, `sourceAddress`, `adaptor`, `authenticate`, `eventId`), `WebhookRequest` (`rawBody`, `headers`, `receivedAt`), `AuthResult`/`AuthFailure`, `ConnectorRegistry.get/adaptors`, `WebhookSecretProvider.secretsFor`, `ZaiConnector(adaptor, secrets, config: Pick<AppConfig, 'webhooks'>)`, `ZAI_CHANNEL`/`ZAI_WEBHOOK_SOURCE`, `AppConfig.webhooks.{zaiSecret,toleranceSeconds}`, `minorUnitsToDecimal`, `signZai`/`parseSignatureHeader`/`anySignatureMatches` are defined once and used with the same names and signatures in every later task.

**Review Focus:** all five lines have tests (signed non-JSON → Task 9; concurrent delivery → Task 9; non-ASCII body → Tasks 5, 7, 9; money edge cases → Tasks 3, 6; disabled channel/source and missing key → Task 9).
