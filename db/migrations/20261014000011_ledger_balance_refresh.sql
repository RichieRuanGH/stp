-- A ledger's balance can now also come from a refresh, not only from a transfer's answer.
--
-- Until now every `stp.ledger_balance` row came from the answer to a credit, so each one named the
-- `rooroo_record` it was read from. The Customers page can also refresh from Integral
-- (`cptyOrgAccountCcyBalances`, read-only): that answer belongs to no deposit and no record, so
-- `source_record_id` may be empty for it.
--
-- `source` says where the figure came from, and ties the two columns together: a figure read from
-- a transfer's answer names that answer, a refreshed one names nothing.
--   DEPOSIT     the answer to a credit (`depositAmount`)
--   WITHDRAWAL  the answer to a debit (`withdrawAmount`); no withdrawal flow exists yet, the value
--               is here so that flow does not need another migration
--   REFRESH     the Customers page's refresh
--
-- The existing rows are all credit answers.

-- migrate:up

ALTER TABLE stp.ledger_balance
  ADD COLUMN source text NOT NULL DEFAULT 'DEPOSIT'
    CONSTRAINT ck_ledger_balance_source CHECK (source IN ('DEPOSIT', 'WITHDRAWAL', 'REFRESH'));

ALTER TABLE stp.ledger_balance ALTER COLUMN source DROP DEFAULT;

ALTER TABLE stp.ledger_balance ALTER COLUMN source_record_id DROP NOT NULL;

ALTER TABLE stp.ledger_balance
  ADD CONSTRAINT ck_ledger_balance_record CHECK ((source = 'REFRESH') = (source_record_id IS NULL));

-- migrate:down

DELETE FROM stp.ledger_balance WHERE source = 'REFRESH';
ALTER TABLE stp.ledger_balance DROP CONSTRAINT ck_ledger_balance_record;
ALTER TABLE stp.ledger_balance ALTER COLUMN source_record_id SET NOT NULL;
ALTER TABLE stp.ledger_balance DROP COLUMN source;
