-- A customer is located on RooRooEx by three fields, and `customer_id` is its only key.
--
-- Decided 2026-10-14. On RooRooEx (Integral) a customer is found by:
--   provider     the organisation that provides the exchange service — us; the same for every
--                customer, and the organisation the broker user signs in to
--   cptyOrg      the customer's organisation; one organisation can have several legal entities
--   cptyAccount  the legal entity: the finest level, holding the balances in different assets.
--                Every credit and every debit is made to a specific account.
-- So one customer here is one legal entity, and the three together locate it.
--
-- `customer.rooroo_user_id` was a single string made of the three (`provider/cptyOrg/cptyAccount`).
-- Nothing needs it: the three columns say the same thing and are checked on their own, so the
-- string, its constraints and the composite foreign keys built on it are removed. Deposits and
-- match attempts now point at the customer by `customer_id` alone, and the ledger is read from the
-- customer.
--
-- What the composite foreign keys used to guarantee — that money matched to one ledger does not
-- silently follow a later correction of that ledger — is kept two ways: a credit (`rooroo_record`)
-- stores the ledger it was booked on, and `stp.check_match` / `stp.check_done_has_match` compare
-- that with the customer's; and a customer whose deposits have been matched cannot have its
-- ledger changed (`trg_customer_ledger_frozen`).
--
-- The three columns stay nullable only for customers created before the ledger existed (they can
-- still be seen, but not credited); `ck_customer_ledger_complete` makes it all three or none, and
-- the API now requires all three for a new customer.
--
-- Irreversible: columns and a key are dropped. Back up before applying anywhere that matters.

-- migrate:up

-- ---------------------------------------------------------------------------------------------
-- 1. Where the ledger is recorded on a credit and on a balance: the three columns, not the string.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE stp.rooroo_record
  ADD COLUMN ledger_provider text, ADD COLUMN ledger_cpty_org text, ADD COLUMN ledger_cpty_account text;
-- Append-only table: its guard has to step aside for the one backfill.
ALTER TABLE stp.rooroo_record DISABLE TRIGGER USER;
UPDATE stp.rooroo_record
   SET ledger_provider = split_part(rooroo_user_id, '/', 1),
       ledger_cpty_org = split_part(rooroo_user_id, '/', 2),
       ledger_cpty_account = split_part(rooroo_user_id, '/', 3);
ALTER TABLE stp.rooroo_record ENABLE TRIGGER USER;
ALTER TABLE stp.rooroo_record
  ALTER COLUMN ledger_provider SET NOT NULL,
  ALTER COLUMN ledger_cpty_org SET NOT NULL,
  ALTER COLUMN ledger_cpty_account SET NOT NULL,
  ADD CONSTRAINT ck_rooroo_record_ledger CHECK (
    ledger_provider ~ '^[A-Za-z0-9_.-]{1,64}$' AND ledger_cpty_org ~ '^[A-Za-z0-9_.-]{1,64}$'
    AND ledger_cpty_account ~ '^[A-Za-z0-9_.-]{1,64}$');
DROP INDEX stp.ix_rooroo_record_user;
ALTER TABLE stp.rooroo_record DROP COLUMN rooroo_user_id;
CREATE INDEX ix_rooroo_record_ledger
  ON stp.rooroo_record (ledger_provider, ledger_cpty_org, ledger_cpty_account, received_at);

ALTER TABLE stp.ledger_balance
  ADD COLUMN ledger_provider text, ADD COLUMN ledger_cpty_org text, ADD COLUMN ledger_cpty_account text;
UPDATE stp.ledger_balance
   SET ledger_provider = split_part(rooroo_user_id, '/', 1),
       ledger_cpty_org = split_part(rooroo_user_id, '/', 2),
       ledger_cpty_account = split_part(rooroo_user_id, '/', 3);
ALTER TABLE stp.ledger_balance
  DROP CONSTRAINT ledger_balance_pkey,
  DROP CONSTRAINT ledger_balance_rooroo_user_id_fkey,
  DROP COLUMN rooroo_user_id,
  ALTER COLUMN ledger_provider SET NOT NULL,
  ALTER COLUMN ledger_cpty_org SET NOT NULL,
  ALTER COLUMN ledger_cpty_account SET NOT NULL,
  ADD PRIMARY KEY (ledger_provider, ledger_cpty_org, ledger_cpty_account, currency);

-- ---------------------------------------------------------------------------------------------
-- 2. Deposits and match attempts point at the customer, by customer_id alone.
-- ---------------------------------------------------------------------------------------------
DROP TRIGGER trg_txn_customer_copy ON stp.deposit_transaction;
DROP TRIGGER trg_txn_done_has_match ON stp.deposit_transaction;
ALTER TABLE stp.deposit_transaction
  DROP CONSTRAINT fk_txn_customer_roo,
  DROP CONSTRAINT ck_txn_match_complete;
DROP INDEX stp.ix_txn_customer;
ALTER TABLE stp.deposit_transaction
  DROP COLUMN rooroo_user_id,
  ADD CONSTRAINT fk_txn_customer FOREIGN KEY (customer_id)
    REFERENCES customer.customer (customer_id) ON DELETE RESTRICT;
CREATE INDEX ix_txn_customer ON stp.deposit_transaction (customer_id, created_at);

ALTER TABLE stp.customer_match_attempt
  DROP CONSTRAINT fk_attempt_customer_roo,
  DROP CONSTRAINT ck_attempt_chosen;
DROP INDEX stp.ix_attempt_customer;
ALTER TABLE stp.customer_match_attempt
  DROP COLUMN rooroo_user_id,
  ADD CONSTRAINT ck_attempt_chosen CHECK ((result = 'MATCHED') = (customer_id IS NOT NULL)),
  ADD CONSTRAINT fk_attempt_customer FOREIGN KEY (customer_id)
    REFERENCES customer.customer (customer_id) ON DELETE RESTRICT;
CREATE INDEX ix_attempt_customer ON stp.customer_match_attempt (customer_id) WHERE customer_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 3. The customer: no key string, three located-by columns that are unique together.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE customer.customer
  DROP CONSTRAINT ck_customer_ledger_key,
  DROP CONSTRAINT uq_customer_roo,
  DROP CONSTRAINT customer_rooroo_user_id_key,
  DROP COLUMN rooroo_user_id;

-- One customer per account: two would both be credited to it. NULLs are distinct, so customers
-- without a ledger do not collide with each other.
CREATE UNIQUE INDEX ux_customer_ledger
  ON customer.customer (ledger_provider, ledger_cpty_org, ledger_cpty_account);

CREATE FUNCTION customer.ledger_frozen_once_used() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ledger_provider IS NOT NULL
     AND (NEW.ledger_provider, NEW.ledger_cpty_org, NEW.ledger_cpty_account)
         IS DISTINCT FROM (OLD.ledger_provider, OLD.ledger_cpty_org, OLD.ledger_cpty_account)
     AND EXISTS (SELECT 1 FROM stp.deposit_transaction WHERE customer_id = OLD.customer_id) THEN
    RAISE EXCEPTION 'customer % has deposits matched to its ledger, so the ledger cannot change', OLD.customer_id
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'customer_ledger_in_use';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_customer_ledger_frozen
  BEFORE UPDATE OF ledger_provider, ledger_cpty_org, ledger_cpty_account ON customer.customer
  FOR EACH ROW EXECUTE FUNCTION customer.ledger_frozen_once_used();

-- ---------------------------------------------------------------------------------------------
-- 4. The rules that compared ledger strings now compare the three columns, through the customer.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stp.check_txn_customer_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a stp.customer_match_attempt;
BEGIN
  SELECT * INTO a FROM stp.customer_match_attempt WHERE txn_id = NEW.txn_id ORDER BY attempt_id DESC LIMIT 1;
  IF NEW.customer_id IS NOT NULL AND (a.attempt_id IS NULL OR a.result <> 'MATCHED'
       OR a.customer_id <> NEW.customer_id
       OR a.whitelist_entry_id IS DISTINCT FROM NEW.whitelist_entry_id) THEN
    RAISE EXCEPTION 'deposit % customer must equal its latest MATCHED customer_match_attempt', NEW.txn_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_txn_customer_copy
  AFTER INSERT OR UPDATE OF customer_id, whitelist_entry_id ON stp.deposit_transaction
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stp.check_txn_customer_copy();

CREATE OR REPLACE FUNCTION stp.check_done_has_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stp.deposit_transaction d WHERE d.txn_id = NEW.txn_id AND d.status = 'DONE')
     AND NOT EXISTS (
       SELECT 1 FROM stp.deposit_match m
       JOIN stp.rooroo_record r USING (rooroo_record_id)
       JOIN stp.deposit_transaction d ON d.txn_id = m.txn_id
       JOIN customer.customer c ON c.customer_id = d.customer_id
       WHERE m.txn_id = NEW.txn_id AND m.match_status = 'MATCHED'
         AND r.ledger_provider = c.ledger_provider AND r.ledger_cpty_org = c.ledger_cpty_org
         AND r.ledger_cpty_account = c.ledger_cpty_account
         AND r.currency = d.currency AND r.amount = d.amount) THEN
    RAISE EXCEPTION 'deposit % cannot be DONE without an agreeing MATCHED RooRoo record', NEW.txn_id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_txn_done_has_match
  AFTER INSERT OR UPDATE OF status, amount, currency, customer_id ON stp.deposit_transaction
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stp.check_done_has_match();

CREATE OR REPLACE FUNCTION stp.check_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d stp.deposit_transaction; r stp.rooroo_record; c stp.rooroo_call_log; cu customer.customer;
BEGIN
  IF NEW.match_status = 'MATCHED' THEN
    SELECT * INTO d FROM stp.deposit_transaction WHERE txn_id = NEW.txn_id FOR SHARE;
    SELECT * INTO r FROM stp.rooroo_record WHERE rooroo_record_id = NEW.rooroo_record_id;
    SELECT * INTO c FROM stp.rooroo_call_log WHERE call_id = r.call_id;
    SELECT * INTO cu FROM customer.customer WHERE customer_id = d.customer_id;
    IF (r.ledger_provider, r.ledger_cpty_org, r.ledger_cpty_account)
         IS DISTINCT FROM (cu.ledger_provider, cu.ledger_cpty_org, cu.ledger_cpty_account)
       OR d.currency <> r.currency
       OR d.amount <> r.amount THEN
      RAISE EXCEPTION 'RooRoo record % does not agree with deposit %', r.rooroo_deposit_id, d.txn_id;
    END IF;
    IF c.txn_id <> d.txn_id OR c.result <> 'SUCCESS'
       OR (r.source = 'CONFIRM_RESPONSE' AND c.call_type <> 'CONFIRM_DEPOSIT')
       OR (r.source = 'TRANSFER_RESPONSE' AND c.call_type <> 'CREATE_DEPOSIT')
       OR (r.source = 'MANUAL_QUERY' AND c.call_type <> 'QUERY_DEPOSIT')
       OR (r.external_ref IS NOT NULL AND r.external_ref <> d.txn_id::text)
       OR d.status = 'FAILED' THEN
      RAISE EXCEPTION 'RooRoo record % is not a valid credit for deposit %', r.rooroo_deposit_id, d.txn_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- migrate:down

DO $$ BEGIN
  RAISE EXCEPTION 'this migration cannot be reversed: it drops rooroo_user_id and composite keys';
END $$;
