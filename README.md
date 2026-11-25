# STP

Straight-through-processing middleware for exchange deposits and withdrawals: it takes in a transfer
(by channel webhook or typed in by an operator), matches it to a customer through the whitelist, has
it reviewed, credits or debits the customer's account on RooRooEx (Integral), and records every step
in an append-only audit trail.

Start with **[docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md)**: the flow in section 1, the
database in section 4, the backend modules in section 5, and the rules every change must keep in
section 10. Design package: `../newSTPrequirements/stp-design-package/`.

## What is in here

| Path                        | What                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------- |
| `apps/api`                  | NestJS backend (port 3100), Kysely on PostgreSQL                                        |
| `apps/console`              | React operator console (port 5173)                                                      |
| `packages/shared`           | Navigation, statuses, permissions and account formats shared by API and console         |
| `packages/rooroo-ex-client` | RooRooEx (Integral) client behind a `deposit` / `withdraw` interface                    |
| `packages/zai-client`       | Zai (pay-in channel) client                                                             |
| `db/`                       | dbmate migrations (`db/migrations`), seed data, database and role creation              |
| `scripts/`                  | `db.sh`, `dev-api.sh` and the other development scripts; they read the repo-root `.env` |
| `docs/`                     | Overview, per-module write-ups, designs and plans, the generated OpenAPI                |

## Run

PostgreSQL is the container of the old system (`balance-ops-postgres`, host port 5433), so start
that first. Then:

```bash
npm install -g pnpm   # once, if pnpm is missing
pnpm i
pnpm db:create        # stp_user, stp_db, stp_db_test (needs the container's superuser)
pnpm db:migrate
pnpm db:seed
pnpm db:demo          # sample data and development passwords (stp_db only)
pnpm dev:api          # API on http://localhost:3100
pnpm dev              # console on http://localhost:5173
```

Settings come from the repo-root `.env` (one level above `stp/`, git-ignored). Variable names are in
`.env.example`; `scripts/dev-api.sh` passes only the ones it lists, so a new variable has to be added
to its `case` as well. Full setup, including the development logins: `docs/PROJECT_OVERVIEW.md`
section 9.

| Command                                                      | Does                                          |
| ------------------------------------------------------------ | --------------------------------------------- |
| `pnpm dev` / `pnpm dev:api`                                  | Console / API                                 |
| `pnpm build`                                                 | Build shared, both clients, API and console   |
| `pnpm lint` / `pnpm format` / `pnpm typecheck`               | Static checks                                 |
| `pnpm test`                                                  | Unit tests of every package                   |
| `pnpm test:int`                                              | API integration tests (needs `stp_db_test`)   |
| `pnpm db:migrate` / `db:status` / `db:rollback` / `db:types` | Migrations, state, rollback, regenerate types |
| `pnpm db:reset-test`                                         | Rebuild the test database                     |
| `pnpm api:openapi` / `pnpm api:openapi:check`                | Regenerate / verify `docs/openapi.json`       |

Before calling a change done: `pnpm lint && pnpm typecheck && pnpm test`, and `pnpm test:int` when it
touches the database.

### Toolchain notes

- `packageManager` pins pnpm. Corepack, which used to activate it automatically, was unbundled
  from Node distributions at v25+, so pnpm is installed with `npm install -g pnpm`.
- `.nvmrc` says 22 and `engines` says `>=22`. The development machine runs Node 26 and everything
  works on both, but the version a release is built and run on is still to be decided.
- There is no Dockerfile or compose service for STP yet: the API and console run directly on the host.

## Why this workspace is at `stp/` and not the repo root

`developer-guide.md` section 2 (in the design package) puts `apps/` and `packages/` at the repo root,
because it assumes a brand-new repository. Here the new system co-exists with a running Express app
whose root `package.json`, `package-lock.json` and `node_modules/` are npm-managed. A pnpm workspace
root at the repo root would mean either two lockfiles in one directory or converting the live old app
to pnpm's symlinked `node_modules`.

Everything **inside** `stp/` follows developer-guide section 2, so when the old system is retired the
contents of `stp/` move up to the root without restructuring. The decision is recorded in the design
package's `docs/design/decisions.md`.

## Status

**Built** (details, tables and API in `docs/PROJECT_OVERVIEW.md`; designs in `docs/superpowers/specs/`):

- Sign-in with local accounts, roles and permissions, access policy, the approval queue
  (single or two-person, per action).
- Deposits: manual entry and the Zai webhook channel, the match engine against the customer
  whitelist, the Waiting Confirm queue and its resolutions, crediting on RooRooEx.
- Withdrawals: manual entry with a live balance check and a per-customer entry lock, debit on
  RooRooEx, resolution of unknown results.
- Customers and whitelist, and Integral's deposit and withdrawal events (History Events).
- Zai: encrypted credentials, users, pay-in accounts and a test console against pre-live.
- External risk review (`risk` schema, `docs/superpowers/specs/2026-11-20-risk-review-design.md`):
  nothing is credited or debited until the risk party approves through the database tables, or two
  people approve locally after a timeout; completion reports go back to the risk party. A stand-in
  risk party runs when `STP_RISK_MODE=mock` (development only).

**Not built:** exchange (FX), reports and reconciliation, the inbound-data pages (raw messages and
adaptor errors), the audit page, SSO and TOTP, the external payout of a withdrawal (how the money
reaches the customer's bank or chain), BCB / CApay / Fireblocks channel adapters.

**Open:** `STP_ROOROO_EX_MODE` defaults to `mock`, so RooRooEx is only called for real when it is set
to `http` with a saved, enabled connection; go-live on a production connection is not settled. Also
open: the risk party's authentication method and field list, and the Node version.

**Look:** `apps/console/src/styles/prototype.css` is a verbatim copy of the prototype's stylesheet
and is never edited; components use the prototype's class names. Anything extra is in
`styles/extras.css`. Fonts are the system fonts (no Google Fonts request).

## Documentation

| Where                                                                                        | What                                                                                                                                          |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/PROJECT_OVERVIEW.md`                                                                   | The entry point: flow, tables, modules, API list, console, rules, known gaps                                                                  |
| `docs/project_description/`                                                                  | Per-module write-ups with an HTML page each; the October ones (deposit, customers, approval, administration) predate withdrawal, Zai and risk |
| `docs/integrations/`                                                                         | RooRooEx, and how to add a channel                                                                                                            |
| `docs/superpowers/specs/`                                                                    | Design documents of recent features; `plans/` holds their implementation plans                                                                |
| `docs/openapi.yaml` / `.json`                                                                | Generated API contract (`pnpm api:openapi`; `pnpm api:openapi:check` verifies it)                                                             |
| `docs/CONSOLE_CONTROLS_API_DB.md`, `FRONTEND_API_DB_MAPPING.md`, `DATABASE_SCHEMA_FOR_ER.md` | Control-by-control mapping of console to API to tables                                                                                        |
