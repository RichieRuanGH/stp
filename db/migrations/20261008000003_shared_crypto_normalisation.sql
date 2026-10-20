-- One definition of how a crypto address and network are normalised before a match key.
--
-- Found on 2026-10-08 while building the match engine: `customer.whitelist_build_key` lower-cases
-- an EVM address and upper-cases the network before calling `customer.crypto_match_key`, but the
-- deposit side called `crypto_match_key` with the channel's raw values. So a whitelist entry for
-- 0xAb..34 stored the key for 0xab..34, while a deposit carrying the same address in checksum case
-- produced the key for 0xAb..34 — and the two never matched.
--
-- The failure mode is the expensive kind: nothing errors. Every EVM deposit whose channel sends a
-- checksum-cased address (which block explorers and most providers do) lands in Waiting Confirm
-- as "customer not matched", and the whitelist looks correct to whoever checks it.
--
-- `CLAUDE.md` says the database builds match keys and code never does, and the deposit side was
-- obeying that. The rule it broke was subtler: the NORMALISATION must also be shared, or the two
-- sides build different keys from the same account. This migration extracts it into functions both
-- sides call, so there is one place to read and one place to change.

-- migrate:up

CREATE FUNCTION customer.normalise_network(p_network text)
  RETURNS text LANGUAGE sql IMMUTABLE AS $$
  -- Upper case so it compares equal to the whitelist, and because
  -- `deposit_transaction_network_check` and `whitelist_entry_network_check` both require it.
  SELECT CASE WHEN p_network IS NULL THEN NULL ELSE upper(btrim(p_network)) END
$$;

COMMENT ON FUNCTION customer.normalise_network(text) IS
  'Network as stored and compared: trimmed and upper case.';

CREATE FUNCTION customer.normalise_crypto_address(p_address text)
  RETURNS text LANGUAGE sql IMMUTABLE AS $$
  -- EVM addresses are compared lower case: the mixed case providers send is a checksum
  -- (EIP-55), not part of the address. Addresses on other chains are case-sensitive and are
  -- only trimmed.
  SELECT CASE
           WHEN p_address IS NULL THEN NULL
           WHEN btrim(p_address) ~ '^0x[0-9A-Fa-f]{40}$' THEN lower(btrim(p_address))
           ELSE btrim(p_address)
         END
$$;

COMMENT ON FUNCTION customer.normalise_crypto_address(text) IS
  'Crypto address as stored and compared: trimmed, and lower case for EVM addresses.';

CREATE FUNCTION customer.crypto_key_from_raw(p_network text, p_address text, p_tag text)
  RETURNS text LANGUAGE sql IMMUTABLE AS $$
  -- The one way to turn a channel's or an operator's raw crypto details into a match key.
  -- Both the whitelist trigger and the deposit writer call this, so the two sides cannot
  -- disagree about what the same account looks like.
  SELECT customer.crypto_match_key(
           customer.normalise_network(p_network),
           customer.normalise_crypto_address(p_address),
           NULLIF(btrim(p_tag), ''))
$$;

COMMENT ON FUNCTION customer.crypto_key_from_raw(text, text, text) IS
  'Crypto match key from raw inputs, applying the shared normalisation. Used by both sides.';

-- Restated with the normalisation delegated. The fiat half is unchanged: it already shared
-- `customer.normalise_account_fields` and `customer.fiat_match_key` with the deposit side.
CREATE OR REPLACE FUNCTION customer.whitelist_build_key()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Only rebuild when the account fields or the crypto address change (type and format are frozen),
  -- so disabling or editing the label of an old entry keeps working even after its format is retired.
  IF TG_OP = 'UPDATE'
     AND NEW.entry_type = OLD.entry_type
     AND NEW.account_scheme IS NOT DISTINCT FROM OLD.account_scheme
     AND NEW.account_fields IS NOT DISTINCT FROM OLD.account_fields
     AND NEW.network IS NOT DISTINCT FROM OLD.network
     AND NEW.address IS NOT DISTINCT FROM OLD.address
     AND NEW.memo_tag IS NOT DISTINCT FROM OLD.memo_tag THEN
    NEW.match_key := OLD.match_key;
    RETURN NEW;
  END IF;
  IF NEW.entry_type = 'FIAT_ACCOUNT' THEN
    IF NEW.account_scheme IS NULL THEN
      RAISE EXCEPTION 'Choose an account format for a bank account entry' USING ERRCODE = 'check_violation';
    END IF;
    -- The format is fixed after insert (trg_whitelist_a_format_frozen), so the retired check is for new entries only.
    IF TG_OP = 'INSERT'
       AND (SELECT status FROM customer.account_scheme WHERE scheme_code = NEW.account_scheme) <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Account format % is retired and cannot be used for new entries', NEW.account_scheme
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.account_fields := customer.normalise_account_fields(NEW.account_scheme, NEW.account_fields);
    NEW.match_key := customer.fiat_match_key(NEW.account_scheme, NEW.account_fields);
  ELSE
    -- Normalised in place as before, through the shared functions, so the stored columns and
    -- the key cannot diverge from what the deposit side computes.
    NEW.network  := customer.normalise_network(NEW.network);
    NEW.address  := customer.normalise_crypto_address(NEW.address);
    NEW.memo_tag := NULLIF(btrim(NEW.memo_tag), '');
    NEW.match_key := customer.crypto_key_from_raw(NEW.network, NEW.address, NEW.memo_tag);
  END IF;
  RETURN NEW;
END $$;

-- migrate:down

-- Restores the original body from schema v0.7, with the normalisation inline again.
CREATE OR REPLACE FUNCTION customer.whitelist_build_key()
  RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.entry_type = OLD.entry_type
     AND NEW.account_scheme IS NOT DISTINCT FROM OLD.account_scheme
     AND NEW.account_fields IS NOT DISTINCT FROM OLD.account_fields
     AND NEW.network IS NOT DISTINCT FROM OLD.network
     AND NEW.address IS NOT DISTINCT FROM OLD.address
     AND NEW.memo_tag IS NOT DISTINCT FROM OLD.memo_tag THEN
    NEW.match_key := OLD.match_key;
    RETURN NEW;
  END IF;
  IF NEW.entry_type = 'FIAT_ACCOUNT' THEN
    IF NEW.account_scheme IS NULL THEN
      RAISE EXCEPTION 'Choose an account format for a bank account entry' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT'
       AND (SELECT status FROM customer.account_scheme WHERE scheme_code = NEW.account_scheme) <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Account format % is retired and cannot be used for new entries', NEW.account_scheme
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.account_fields := customer.normalise_account_fields(NEW.account_scheme, NEW.account_fields);
    NEW.match_key := customer.fiat_match_key(NEW.account_scheme, NEW.account_fields);
  ELSE
    IF NEW.network IS NOT NULL THEN NEW.network := upper(btrim(NEW.network)); END IF;
    IF NEW.address ~ '^0x[0-9A-Fa-f]{40}$' THEN NEW.address := lower(NEW.address); END IF;
    NEW.match_key := customer.crypto_match_key(NEW.network, NEW.address, NULLIF(btrim(NEW.memo_tag), ''));
  END IF;
  RETURN NEW;
END $$;

DROP FUNCTION customer.crypto_key_from_raw(text, text, text);
DROP FUNCTION customer.normalise_crypto_address(text);
DROP FUNCTION customer.normalise_network(text);
