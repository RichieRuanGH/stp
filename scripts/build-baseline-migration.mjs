#!/usr/bin/env node
/**
 * Rebuilds the baseline migration from the design package's three DDL files.
 *
 * Those files are the design owner's source of truth. Rather than copying them by hand, this
 * concatenates them in the documented load order and wraps them as a dbmate migration.
 *
 * Only run this BEFORE the baseline has been applied anywhere that matters: once a migration
 * has run, it must never change (CLAUDE.md). A later schema change is a new migration file.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DDL = resolve(here, '../../newSTPrequirements/stp-design-package/docs/design/db');
const OUT = resolve(here, '../db/migrations/20261007000001_schema_v0_7.sql');

/** The load order is documented in docs/design/db/README.md and must not be reordered. */
const FILES = ['schema.sql', 'auth_audit.sql', 'schema_iam_links.sql'];

const header = `-- migrate:up
--
-- The design package's baseline schema, as the first migration.
--
-- Built by \`pnpm db:build-baseline\` from, in this exact load order:
--   docs/design/db/schema.sql            (v0.7)  schemas raw, stp, customer
--   docs/design/db/auth_audit.sql        (v0.5)  schemas iam, audit
--   docs/design/db/schema_iam_links.sql          foreign keys between them, approval triggers
--
-- Those three files are the design owner's source of truth and are NOT edited here. From now
-- on every schema change is a NEW migration file; this one is never edited once applied
-- (CLAUDE.md, developer-guide section 5.7). To take a revised baseline before the first
-- release, re-run the build script.
--
-- The whole migration runs in one transaction, so a failure leaves nothing behind.

`;

const body = FILES.map((name) => {
  const text = readFileSync(join(DDL, name), 'utf8');
  return `-- ===== BEGIN ${name} =====\n\n${text.trimEnd()}\n\n-- ===== END ${name} =====\n`;
}).join('\n');

const down = `
-- migrate:down
--
-- Drops everything this migration created. The five schemas own every table, function and
-- trigger, so dropping them in reverse dependency order is enough.
DROP SCHEMA IF EXISTS audit CASCADE;
DROP SCHEMA IF EXISTS iam CASCADE;
DROP SCHEMA IF EXISTS customer CASCADE;
DROP SCHEMA IF EXISTS stp CASCADE;
DROP SCHEMA IF EXISTS raw CASCADE;
`;

writeFileSync(OUT, header + body + down);
console.log(`Baseline migration rebuilt from ${FILES.length} DDL files -> ${OUT}`);
