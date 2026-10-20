-- migrate:up

-- A bank account can be held in several assets, and more than one customer can use one account.
--
-- Decided 2026-10-15:
--  * One entry per customer, account and asset. The same customer can have the same account once
--    for each asset (USD, AUD…); a second entry for the same asset is a duplicate.
--  * Another customer may use an account that is already on the whitelist, but only knowingly: the
--    operator confirms it and gives a reason, which is stored on the entry
--    (`shared_account_reason`) and written to the audit log. The database refuses an entry for a
--    shared account that carries no reason.
-- Deposits from a shared account match both customers, so they go to Waiting Confirm
-- (MULTIPLE_CUSTOMERS) for a person to choose.

DROP INDEX customer.ux_whitelist_fiat_active;
DROP INDEX customer.ux_whitelist_crypto_active;

CREATE UNIQUE INDEX ux_whitelist_fiat_active
  ON customer.whitelist_entry (customer_id, institution_code, account_number, (upper(currency)))
  WHERE status = 'ACTIVE' AND entry_type = 'FIAT_ACCOUNT';
CREATE UNIQUE INDEX ux_whitelist_crypto_active
  ON customer.whitelist_entry (customer_id, network, address, (coalesce(memo_tag, '')), (upper(currency)))
  WHERE status = 'ACTIVE' AND entry_type = 'CRYPTO_ADDRESS';

-- Matching looks an account up across customers; the unique indexes above start with the customer.
CREATE INDEX ix_whitelist_fiat_account
  ON customer.whitelist_entry (institution_code, account_number)
  WHERE status = 'ACTIVE' AND entry_type = 'FIAT_ACCOUNT';
CREATE INDEX ix_whitelist_crypto_account
  ON customer.whitelist_entry (network, address, (coalesce(memo_tag, '')))
  WHERE status = 'ACTIVE' AND entry_type = 'CRYPTO_ADDRESS';

ALTER TABLE customer.whitelist_entry
  ADD COLUMN shared_account_reason text
  CONSTRAINT ck_whitelist_shared_reason CHECK (shared_account_reason IS NULL OR btrim(shared_account_reason) <> '');

-- An ACTIVE entry for an account another customer already has ACTIVE carries the reason.
-- Runs after trg_whitelist_normalise (triggers fire by name), so the account is compared normalised.
CREATE FUNCTION customer.require_shared_account_reason() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'ACTIVE'
     AND (TG_OP = 'INSERT' OR OLD.status <> 'ACTIVE')
     AND NEW.shared_account_reason IS NULL
     AND EXISTS (
       SELECT 1 FROM customer.whitelist_entry o
       WHERE o.status = 'ACTIVE' AND o.entry_id <> NEW.entry_id AND o.customer_id <> NEW.customer_id
         AND o.entry_type = NEW.entry_type
         AND ((NEW.entry_type = 'FIAT_ACCOUNT'
               AND o.institution_code = NEW.institution_code AND o.account_number = NEW.account_number)
           OR (NEW.entry_type = 'CRYPTO_ADDRESS'
               AND o.network = NEW.network AND o.address = NEW.address
               AND coalesce(o.memo_tag, '') = coalesce(NEW.memo_tag, '')))) THEN
    RAISE EXCEPTION 'another customer already uses this account; a reason for sharing it is required'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_whitelist_shared_account BEFORE INSERT OR UPDATE OF status ON customer.whitelist_entry
  FOR EACH ROW EXECUTE FUNCTION customer.require_shared_account_reason();

INSERT INTO audit.dict_event_type VALUES
  ('WHITELIST_ACCOUNT_SHARED', 'DATA_CHANGE', 'Whitelist account shared',
   'An operator confirmed a whitelist entry for an account another customer already uses; detail holds the other customers and the reason',
   true, 41);

-- migrate:down

DELETE FROM audit.event_log WHERE event_type = 'WHITELIST_ACCOUNT_SHARED';
DELETE FROM audit.dict_event_type WHERE code = 'WHITELIST_ACCOUNT_SHARED';
DROP TRIGGER trg_whitelist_shared_account ON customer.whitelist_entry;
DROP FUNCTION customer.require_shared_account_reason();
ALTER TABLE customer.whitelist_entry DROP COLUMN shared_account_reason;
DROP INDEX customer.ix_whitelist_crypto_account;
DROP INDEX customer.ix_whitelist_fiat_account;
DROP INDEX customer.ux_whitelist_crypto_active;
DROP INDEX customer.ux_whitelist_fiat_active;
CREATE UNIQUE INDEX ux_whitelist_fiat_active
  ON customer.whitelist_entry (institution_code, account_number)
  WHERE status = 'ACTIVE' AND entry_type = 'FIAT_ACCOUNT';
CREATE UNIQUE INDEX ux_whitelist_crypto_active
  ON customer.whitelist_entry (network, address, (coalesce(memo_tag, '')))
  WHERE status = 'ACTIVE' AND entry_type = 'CRYPTO_ADDRESS';
