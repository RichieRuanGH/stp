-- Where a customer is credited on Integral: provider + customer organisation + legal entity.
--
-- Decided 2026-10-09: RooRooEx runs on Integral, whose deposit and withdraw calls address a
-- ledger by three values — `provider` (the broker organisation), `cptyOrg` (the customer
-- organisation) and `cptyAccount` (the legal entity that holds the balance). One
-- `rooroo_user_id` string could not say which three.
--
-- `rooroo_user_id` stays, as the ledger's single key: `provider/cptyOrg/cptyAccount`. Every rule
-- built on it keeps working unchanged — the composite foreign keys from deposits and match
-- attempts, its uniqueness, and `stp.check_done_has_match`, which compares the RooRoo record's
-- user with the deposit's. `ck_customer_ledger_key` makes the two spellings unable to disagree,
-- and the existing UNIQUE on `rooroo_user_id` makes one ledger belong to one customer.
--
-- Nullable for the customers created before this, which have a `rooroo_user_id` in no
-- particular format and no ledger. They can still be matched; crediting refuses them and sends
-- the deposit to Waiting Confirm, where the customer is given a ledger and the deposit retried.

-- migrate:up

ALTER TABLE customer.customer
  ADD COLUMN ledger_provider     text,
  ADD COLUMN ledger_cpty_org     text,
  ADD COLUMN ledger_cpty_account text,
  -- '/' separates the parts of the key, so no part may contain one.
  ADD CONSTRAINT ck_customer_ledger_parts CHECK (
        (ledger_provider     IS NULL OR ledger_provider     ~ '^[A-Za-z0-9_.-]{1,64}$')
    AND (ledger_cpty_org     IS NULL OR ledger_cpty_org     ~ '^[A-Za-z0-9_.-]{1,64}$')
    AND (ledger_cpty_account IS NULL OR ledger_cpty_account ~ '^[A-Za-z0-9_.-]{1,64}$')),
  -- All three or none: a ledger with a missing part addresses nothing.
  ADD CONSTRAINT ck_customer_ledger_complete CHECK (
    num_nulls(ledger_provider, ledger_cpty_org, ledger_cpty_account) IN (0, 3)),
  ADD CONSTRAINT ck_customer_ledger_key CHECK (
    ledger_provider IS NULL
    OR rooroo_user_id = ledger_provider || '/' || ledger_cpty_org || '/' || ledger_cpty_account);

COMMENT ON COLUMN customer.customer.ledger_provider IS
  'Integral provider (broker) organisation of the ledger this customer is credited on.';
COMMENT ON COLUMN customer.customer.ledger_cpty_org IS
  'Integral customer organisation (cptyOrg) of the ledger.';
COMMENT ON COLUMN customer.customer.ledger_cpty_account IS
  'Integral legal entity (cptyAccount / cptyLe): the ledger that holds the balance.';

-- migrate:down

ALTER TABLE customer.customer
  DROP CONSTRAINT ck_customer_ledger_key,
  DROP CONSTRAINT ck_customer_ledger_complete,
  DROP CONSTRAINT ck_customer_ledger_parts,
  DROP COLUMN ledger_cpty_account,
  DROP COLUMN ledger_cpty_org,
  DROP COLUMN ledger_provider;
