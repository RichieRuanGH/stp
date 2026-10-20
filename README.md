# STP Console

Front-end for the STP middleware. Design package: `../newSTPrequirements/stp-design-package/`.

## Run

```bash
npm install -g pnpm   # once, if pnpm is missing
pnpm i
pnpm dev              # console on http://localhost:5173
```

| Command                                        | Does                               |
| ---------------------------------------------- | ---------------------------------- |
| `pnpm dev`                                     | Console on 5173                    |
| `pnpm build`                                   | Production build of `apps/console` |
| `pnpm lint` / `pnpm format` / `pnpm typecheck` | Static checks                      |
| `pnpm test`                                    | Vitest                             |

Before calling a change done: `pnpm lint && pnpm typecheck && pnpm test`.

### Toolchain notes

- `packageManager` pins pnpm. Corepack, which used to activate it automatically, was unbundled
  from Node distributions at v25+, so pnpm is installed with `npm install -g pnpm`.
- `.nvmrc` says 22, which is the version the design specifies (developer-guide section 1). The
  machine this was built on runs Node 26 and everything here works on both, but **the target
  version needs confirming before `apps/api` starts**, since that is where the API and CI will
  disagree if it is left unsettled.

## Why this workspace is at `stp/` and not the repo root

`docs/developer-guide.md` section 2 puts `apps/` and `packages/` at the repo root, because it
assumes a brand-new repository. Here the new system co-exists with a running Express app whose
root `package.json`, `package-lock.json` and `node_modules/` are npm-managed. A pnpm workspace
root at the repo root would mean either two lockfiles in one directory or converting the live
old app to pnpm's symlinked `node_modules`.

Everything **inside** `stp/` follows developer-guide section 2 exactly, so adding `apps/api`,
`packages/rooroo-ex-client`, `db/` and `tools/` later needs no restructuring. When the old
system is retired, the contents of `stp/` move up to the root.

Recorded in `docs/design/decisions.md`.

## Status: phase 1 — interface only

No API, no database, no mock data.

**Built:** the shell (navigation rail, breadcrumbs, EN/中文, theme following the system,
operator/admin view switch), login, system chooser, manual entry, deposit transactions,
Waiting Confirm, customers and whitelist, plus seventeen placeholder pages that show the
prototype's description of each future page.

**Look:** `apps/console/src/styles/prototype.css` is a verbatim copy of
`docs/design/frontend/console-prototype.html`'s stylesheet and is never edited; components use
the prototype's class names. Anything extra is in `styles/extras.css`. Fonts are the system
fonts (no Google Fonts request).

**Not built:** anything that needs data. `apps/console/src/api/` returns empty results
everywhere — see its README. `src/app/auth-state.tsx` authenticates nobody.

**Needs review:** the manual entry page (the prototype has none, so its fields are derived
rather than approved).

**Known gap:** the whitelist form has no Label or Currency input yet; both are NOT NULL in
`customer.whitelist_entry`. Added when the form is wired to the API.

**Next:** `apps/api` (NestJS + Kysely, migrations from the three DDL files), then mock data,
then unified login. Decisions for this phase: `docs/design/decisions.md` §10.
