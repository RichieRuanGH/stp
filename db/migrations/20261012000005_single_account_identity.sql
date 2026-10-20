-- One account identity: institution code + account number (fiat), network + address + tag (crypto).
--
-- Decided 2026-10-12. The schema allowed any number of fiat account formats (AU BSB, UK sort
-- code, IBAN, ABA, SWIFT…), each with its own fields, and kept them apart with a field
-- dictionary, a jsonb column and a derived `match_key` string. The business has since confirmed
-- that every region settles through one system, so a bank account is always an institution plus
-- an account number. The machinery for "many formats" is therefore removed:
--
--   customer.whitelist_entry   account_scheme, account_fields, match_key
--                              → institution_code, account_number (fiat); address, network,
--                                memo_tag (crypto) stay. Uniqueness is on the columns.
--   stp.deposit_transaction    sender_account_fields (jsonb)
--                              → sender_institution_code, sender_account_number
--   stp.deposit_sender_key     dropped: one deposit has one sender identity, held on the deposit
--   stp.customer_match_candidate.match_key  dropped: the entry it points at is the identity
--   customer.account_scheme, account_scheme_field and their dictionaries, and every function that
--   built or validated a match key, are dropped.
--
-- Matching is now a join on columns. Both sides are normalised by the same database functions
-- (migration 3's lesson: sharing the key builder is not enough, the normalisation must be shared
-- too), so a whitelist entry and a deposit for the same account always hold the same values.
-- The original text a channel sent stays in raw.raw_message.
--
-- What the formats are (ASSUMED; one-line CHECK changes if the business says otherwise):
--   institution code  3 to 11 letters or digits   BSB 6, sort code 6, ABA 9, BIC 8 or 11
--   account number    4 to 34 letters or digits    covers domestic numbers and a whole IBAN
-- Spaces and punctuation are removed and letters upper-cased before the check. IBAN check digits
-- (mod 97) are no longer verified: they were an IBAN-format feature.
--
-- Existing data: whitelist entries and deposits are mapped from their old fields (BSB, sort
-- code, routing number or BIC as the institution; IBAN with a BIC as institution = BIC,
-- account = IBAN). A whitelist entry that cannot be mapped (an IBAN without a BIC) stops the
-- migration with a message, rather than inventing an institution. A deposit that cannot be
-- mapped keeps no sender account, which the schema allows (it goes to Waiting Confirm).
--
-- The backfill is a reshaping, not a business change, so it runs with the tables' triggers
-- switched off: no change_log row, audit event, updated_at or row_version is written for it.
-- All of this runs in one transaction.
--
-- IRREVERSIBLE: the dropped tables and columns are not restored by `down`. Back up first.
-- `pnpm db:reset-test` no longer rolls migrations back, so it does not need `down` to work.

-- migrate:up

-- ---------------------------------------------------------------------------------------------
-- 1. Shared normalisation and format rules. One definition each; every table uses them.
-- ---------------------------------------------------------------------------------------------

-- Letters and digits only, upper case; NULL when nothing is left. "062-000" → "062000".
CREATE FUNCTION customer.normalise_account_part(v text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(upper(regexp_replace(v, '[^A-Za-z0-9]', '', 'g')), '')
$$;

-- The formats, normalised input. Used by CHECK constraints (the guarantee) and by the triggers
-- below (the readable message), so a rule is written once.
CREATE FUNCTION customer.is_institution_code(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT v ~ '^[A-Z0-9]{3,11}$' $$;

CREATE FUNCTION customer.is_account_number(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT v ~ '^[A-Z0-9]{4,34}$' $$;

-- Normalises an institution code and account number and raises a readable error naming the
-- field, as the old field dictionary did. Returns both, normalised; NULL, NULL when neither given.
CREATE FUNCTION customer.check_account_parts(
  p_institution text, p_account text, p_required boolean,
  OUT institution_code text, OUT account_number text)
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  institution_code := customer.normalise_account_part(p_institution);
  account_number   := customer.normalise_account_part(p_account);

  IF institution_code IS NULL AND account_number IS NULL AND NOT p_required THEN
    RETURN;
  END IF;
  IF institution_code IS NULL THEN
    RAISE EXCEPTION 'Institution code is required' USING ERRCODE = 'check_violation';
  END IF;
  IF account_number IS NULL THEN
    RAISE EXCEPTION 'Account number is required' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT customer.is_institution_code(institution_code) THEN
    RAISE EXCEPTION 'Institution code is not valid (3 to 11 letters or digits)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT customer.is_account_number(account_number) THEN
    RAISE EXCEPTION 'Account number is not valid (4 to 34 letters or digits)'
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. New columns, nullable until backfilled.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE customer.whitelist_entry
  ADD COLUMN institution_code text,
  ADD COLUMN account_number   text;

ALTER TABLE stp.deposit_transaction
  ADD COLUMN sender_institution_code text,
  ADD COLUMN sender_account_number   text;

-- ---------------------------------------------------------------------------------------------
-- 3. Backfill, from the old fields, with triggers off (see the header).
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION pg_temp.legacy_institution(scheme text, f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE scheme
    WHEN 'AU_BSB'        THEN f ->> 'bsb'
    WHEN 'UK_SORT_CODE'  THEN f ->> 'sort_code'
    WHEN 'US_ABA'        THEN f ->> 'routing_number'
    WHEN 'SWIFT_ACCOUNT' THEN f ->> 'bic'
    WHEN 'IBAN'          THEN f ->> 'bic'
  END
$$;

CREATE FUNCTION pg_temp.legacy_account(scheme text, f jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN scheme = 'IBAN' THEN f ->> 'iban' ELSE f ->> 'account_number' END
$$;

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n
  FROM customer.whitelist_entry e
  WHERE e.entry_type = 'FIAT_ACCOUNT'
    AND (customer.normalise_account_part(pg_temp.legacy_institution(e.account_scheme, e.account_fields)) IS NULL
      OR customer.normalise_account_part(pg_temp.legacy_account(e.account_scheme, e.account_fields)) IS NULL);
  IF n > 0 THEN
    RAISE EXCEPTION
      '% fiat whitelist entries cannot be mapped to an institution code + account number (an IBAN entry needs a BIC). Disable or fix them, then run the migration again.', n;
  END IF;
END $$;

ALTER TABLE customer.whitelist_entry DISABLE TRIGGER USER;
ALTER TABLE stp.deposit_transaction  DISABLE TRIGGER USER;

UPDATE customer.whitelist_entry e
SET institution_code = customer.normalise_account_part(pg_temp.legacy_institution(e.account_scheme, e.account_fields)),
    account_number   = customer.normalise_account_part(pg_temp.legacy_account(e.account_scheme, e.account_fields))
WHERE e.entry_type = 'FIAT_ACCOUNT';

-- A deposit's old sender fields were grouped by format and could hold several; the first format
-- (in this order) that has both parts is the account.
UPDATE stp.deposit_transaction d
SET sender_institution_code = m.institution_code,
    sender_account_number   = m.account_number
FROM (
  SELECT DISTINCT ON (x.txn_id) x.txn_id,
         customer.normalise_account_part(pg_temp.legacy_institution(s.key, s.value)) AS institution_code,
         customer.normalise_account_part(pg_temp.legacy_account(s.key, s.value))     AS account_number
  FROM stp.deposit_transaction x, jsonb_each(x.sender_account_fields) s
  WHERE x.sender_account_fields IS NOT NULL
    AND customer.normalise_account_part(pg_temp.legacy_institution(s.key, s.value)) IS NOT NULL
    AND customer.normalise_account_part(pg_temp.legacy_account(s.key, s.value)) IS NOT NULL
  ORDER BY x.txn_id,
           array_position(ARRAY['AU_BSB', 'UK_SORT_CODE', 'US_ABA', 'SWIFT_ACCOUNT', 'IBAN'], s.key)
) m
WHERE m.txn_id = d.txn_id;

-- ---------------------------------------------------------------------------------------------
-- 4. Remove the old design: triggers and constraints first, then columns, tables, functions.
-- ---------------------------------------------------------------------------------------------

DROP TRIGGER trg_whitelist_build_key      ON customer.whitelist_entry;
DROP TRIGGER trg_whitelist_a_format_frozen ON customer.whitelist_entry;
DROP TRIGGER trg_txn_sender_frozen        ON stp.deposit_transaction;

ALTER TABLE customer.whitelist_entry
  DROP CONSTRAINT ck_whitelist_fiat,
  DROP CONSTRAINT ck_whitelist_crypto,
  DROP CONSTRAINT ck_whitelist_key_prefix,
  DROP CONSTRAINT ck_whitelist_address_chars;
DROP INDEX customer.ux_whitelist_match_active;
DROP INDEX customer.ix_whitelist_scheme;
ALTER TABLE customer.whitelist_entry
  DROP COLUMN account_scheme,
  DROP COLUMN account_fields,
  DROP COLUMN match_key;

ALTER TABLE stp.deposit_transaction
  DROP CONSTRAINT ck_txn_fiat_fields,
  DROP CONSTRAINT deposit_transaction_sender_account_fields_check,
  DROP COLUMN sender_account_fields;

ALTER TABLE stp.customer_match_candidate DROP COLUMN match_key;

DROP TABLE stp.deposit_sender_key;
DROP TABLE customer.account_scheme_field;
DROP TABLE customer.account_scheme;
DROP TABLE customer.dict_normalise_rule;
DROP TABLE customer.dict_field_validator;
DROP TABLE customer.dict_scheme_status;

DROP FUNCTION customer.whitelist_build_key();
DROP FUNCTION customer.whitelist_format_frozen();
DROP FUNCTION stp.deposit_sender_frozen();
DROP FUNCTION customer.account_scheme_field_guard();
DROP FUNCTION customer.crypto_key_from_raw(text, text, text);
DROP FUNCTION customer.crypto_match_key(text, text, text);
DROP FUNCTION customer.fiat_match_key(text, jsonb);
DROP FUNCTION customer.normalise_account_fields(text, jsonb);
DROP FUNCTION customer.normalise_value(text, text);
DROP FUNCTION customer.iban_mod97_ok(text);

-- ---------------------------------------------------------------------------------------------
-- 5. The new rules. Constraints are the guarantee; the triggers normalise and explain.
-- ---------------------------------------------------------------------------------------------

-- Whitelist ------------------------------------------------------------------------------------

ALTER TABLE customer.whitelist_entry
  ADD CONSTRAINT ck_whitelist_fiat CHECK (
    entry_type <> 'FIAT_ACCOUNT'
    OR (institution_code IS NOT NULL AND account_number IS NOT NULL
        AND address IS NULL AND network IS NULL AND memo_tag IS NULL)),
  ADD CONSTRAINT ck_whitelist_crypto CHECK (
    entry_type <> 'CRYPTO_ADDRESS'
    OR (address IS NOT NULL AND network IS NOT NULL
        AND institution_code IS NULL AND account_number IS NULL AND account_name IS NULL)),
  ADD CONSTRAINT ck_whitelist_account_format CHECK (
    (institution_code IS NULL OR customer.is_institution_code(institution_code))
    AND (account_number IS NULL OR customer.is_account_number(account_number))),
  ADD CONSTRAINT ck_whitelist_address_chars CHECK (address !~ '[[:space:]]');

-- One ACTIVE entry per account. The old unique index was on the derived key; this is the same
-- rule on the columns that now carry the identity.
CREATE UNIQUE INDEX ux_whitelist_fiat_active
  ON customer.whitelist_entry (institution_code, account_number)
  WHERE status = 'ACTIVE' AND entry_type = 'FIAT_ACCOUNT';
CREATE UNIQUE INDEX ux_whitelist_crypto_active
  ON customer.whitelist_entry (network, address, (coalesce(memo_tag, '')))
  WHERE status = 'ACTIVE' AND entry_type = 'CRYPTO_ADDRESS';

CREATE FUNCTION customer.whitelist_normalise() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_type = 'FIAT_ACCOUNT' THEN
    SELECT p.institution_code, p.account_number INTO NEW.institution_code, NEW.account_number
    FROM customer.check_account_parts(NEW.institution_code, NEW.account_number, true) p;
  ELSE
    NEW.network  := customer.normalise_network(NEW.network);
    NEW.address  := customer.normalise_crypto_address(NEW.address);
    NEW.memo_tag := NULLIF(btrim(NEW.memo_tag), '');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_whitelist_normalise BEFORE INSERT OR UPDATE ON customer.whitelist_entry
  FOR EACH ROW EXECUTE FUNCTION customer.whitelist_normalise();

-- An entry's type cannot change: disable it and add a new one. (The account details can be
-- corrected in place only through a change that is itself logged; the API does not offer it.)
CREATE FUNCTION customer.whitelist_type_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_type <> OLD.entry_type THEN
    RAISE EXCEPTION 'Entry type cannot change. Disable this entry and add a new one.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_whitelist_type_frozen BEFORE UPDATE OF entry_type ON customer.whitelist_entry
  FOR EACH ROW EXECUTE FUNCTION customer.whitelist_type_frozen();

-- Deposits -------------------------------------------------------------------------------------

ALTER TABLE stp.deposit_transaction
  ADD CONSTRAINT ck_txn_sender_account_complete CHECK (
    (sender_institution_code IS NULL) = (sender_account_number IS NULL)),
  ADD CONSTRAINT ck_txn_sender_account_format CHECK (
    (sender_institution_code IS NULL OR customer.is_institution_code(sender_institution_code))
    AND (sender_account_number IS NULL OR customer.is_account_number(sender_account_number))),
  -- Each rail's fields belong to that rail only. The old schema guarded one direction (a crypto
  -- deposit could not carry fiat account fields) and left the other to the adaptor.
  ADD CONSTRAINT ck_txn_fiat_fields CHECK (
    rail = 'FIAT'
    OR (sender_account_name IS NULL AND sender_institution_code IS NULL
        AND sender_account_number IS NULL)),
  ADD CONSTRAINT ck_txn_crypto_fields CHECK (
    rail = 'CRYPTO'
    OR (sender_address IS NULL AND network IS NULL AND memo_tag IS NULL AND tx_hash IS NULL));

-- Normalises the sender identity on the way in, with the same functions the whitelist uses, so
-- the two sides cannot hold different spellings of one account. A deposit with no usable sender
-- details is stored (and goes to Waiting Confirm), so neither part is required; but one without
-- the other is refused with a message naming the missing part.
CREATE FUNCTION stp.deposit_normalise_sender() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT p.institution_code, p.account_number
    INTO NEW.sender_institution_code, NEW.sender_account_number
  FROM customer.check_account_parts(NEW.sender_institution_code, NEW.sender_account_number, false) p;

  NEW.network        := customer.normalise_network(NEW.network);
  NEW.sender_address := customer.normalise_crypto_address(NEW.sender_address);
  NEW.memo_tag       := NULLIF(btrim(NEW.memo_tag), '');
  RETURN NEW;
END $$;
CREATE TRIGGER trg_txn_normalise_sender BEFORE INSERT ON stp.deposit_transaction
  FOR EACH ROW EXECUTE FUNCTION stp.deposit_normalise_sender();

-- The sender account is evidence, written once.
CREATE FUNCTION stp.deposit_sender_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sender_institution_code IS DISTINCT FROM OLD.sender_institution_code
     OR NEW.sender_account_number IS DISTINCT FROM OLD.sender_account_number THEN
    RAISE EXCEPTION 'Sender details of a deposit cannot change after it is stored'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_txn_sender_frozen
  BEFORE UPDATE OF sender_institution_code, sender_account_number ON stp.deposit_transaction
  FOR EACH ROW EXECUTE FUNCTION stp.deposit_sender_frozen();

-- Matching reads these. The whitelist's partial unique indexes serve the join from the other side.
CREATE INDEX ix_txn_sender_account ON stp.deposit_transaction (sender_institution_code, sender_account_number)
  WHERE sender_institution_code IS NOT NULL;

-- Back on, now that the backfill is done and the new triggers exist.
ALTER TABLE customer.whitelist_entry ENABLE TRIGGER USER;
ALTER TABLE stp.deposit_transaction  ENABLE TRIGGER USER;

COMMENT ON COLUMN customer.whitelist_entry.institution_code IS
  'Fiat: the bank or institution identifier (BSB, sort code, routing number, BIC…), normalised.';
COMMENT ON COLUMN customer.whitelist_entry.account_number IS
  'Fiat: the account number at that institution (an IBAN fits), normalised.';
COMMENT ON COLUMN stp.deposit_transaction.sender_institution_code IS
  'Fiat: the sender''s institution identifier, normalised; the original text is in raw.raw_message.';
COMMENT ON COLUMN stp.deposit_transaction.sender_account_number IS
  'Fiat: the sender''s account number, normalised; the original text is in raw.raw_message.';

-- migrate:down

DO $$
BEGIN
  RAISE EXCEPTION
    'Migration 20261012000005 is irreversible: it drops the account formats, match keys and sender keys. Restore from a backup, or rebuild the database (pnpm db:reset-test).';
END $$;
