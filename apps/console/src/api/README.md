# The data boundary

Everything the console knows about where data comes from is in this folder. Phase 1 has no API
and no database, so every function returns an empty result and says so (`wired: false`).

## Wiring it up

```bash
grep -rn "NOT_IMPLEMENTED_EMPTY_PAGE\|wired: false\|NOT WIRED" .
```

That grep is the task list: each hit is one function to point at a real endpoint.

## Rules that must survive the wiring

- **Amounts are `string` everywhere.** Never `number`: the column is `numeric(38,18)` and a
  float loses precision silently. `stp/eslint.config.js` bans `Number()`, `parseFloat`,
  `parseInt` and unary `+` in this folder and in `pages/`, and `amount-safety.test.ts` fails if
  that rule is switched off inline.
- **Currency and asset are opaque strings.** No format check, no list (`decisions.md` §3).
- **Database columns are snake_case; this folder maps them to camelCase.** Nothing outside
  `api/` sees a snake_case key.
- **Never build a match key here.** Only the database builds them (`decisions.md` §4).
- **`wired: false` means "not connected", not "no rows".** Pages show a different message for
  each. Set it to `true` only when a call really reaches an endpoint.
- **Whitelist entries need `label` and `currency`** (NOT NULL in the schema). The form must ask
  for both when `createWhitelistEntry` is wired.

## Contracts the pages already rely on

- **Errors.** A non-2xx response must be thrown as `ApiError(status, code, message, requestId)`
  from `errors.ts`. Pages branch on `code`, never on the message. Manual entry already renders
  `409 DUPLICATE_TRANSACTION_ID` under the transaction ID field.
- **Manual entry payload.** `pages/manual/to-manual-input.ts` builds the request body from the
  validated form: empty optionals are `null`, only the chosen format's account fields are sent,
  values are sent as typed (the database normalises them), amounts stay strings.
- **Deposit list.** `DepositQuery.reason` must be filtered server-side, together with paging;
  the page no longer filters rows in the browser.
- **Whitelist and customer forms** submit the validated values (the whitelist form adds
  `entryType` and `accountFormat`). Once wired, close the panel on success and keep it open
  with the error on failure; until then the panel says nothing was stored.
