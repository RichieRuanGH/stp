-- Waiting Confirm reworked, 2026-10-15.
--
-- 1. Two reasons go. Integral answers a credit in ONE call (see 20261013000006), so there is no
--    separate confirm step that can fail, and it echoes neither the amount nor anything else to
--    compare a credit against. `ROOROO_CONFIRM_FAILED` and `CONFIRM_MISMATCH` described a step
--    and a check that do not exist; what they stood for is now part of `ROOROO_DEPOSIT_FAILED`,
--    told apart by what Integral answered. No row anywhere used either.
--
-- 2. A customer's RooRooEx account is frozen only once it has been used for a CREDIT, not merely
--    once a deposit points at the customer. Before, a deposit that Integral refused because the
--    account was wrong (`Invalid.TradingParty`) tied the customer's account for ever, so the one
--    fix — correct the account — was impossible. A customer whose deposit has a MATCHED RooRoo
--    record stays frozen: money moved against that account.

-- migrate:up

DELETE FROM stp.dict_wc_reason WHERE code IN ('ROOROO_CONFIRM_FAILED', 'CONFIRM_MISMATCH');

CREATE OR REPLACE FUNCTION customer.ledger_frozen_once_used() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ledger_provider IS NOT NULL
     AND (NEW.ledger_provider, NEW.ledger_cpty_org, NEW.ledger_cpty_account)
         IS DISTINCT FROM (OLD.ledger_provider, OLD.ledger_cpty_org, OLD.ledger_cpty_account)
     AND EXISTS (
       SELECT 1
       FROM stp.deposit_match m
       JOIN stp.deposit_transaction d ON d.txn_id = m.txn_id
       WHERE d.customer_id = OLD.customer_id AND m.match_status = 'MATCHED') THEN
    RAISE EXCEPTION 'customer % has credited deposits on its ledger, so the ledger cannot change', OLD.customer_id
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'customer_ledger_in_use';
  END IF;
  RETURN NEW;
END $$;

-- migrate:down

CREATE OR REPLACE FUNCTION customer.ledger_frozen_once_used() RETURNS trigger
LANGUAGE plpgsql AS $$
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

INSERT INTO stp.dict_wc_reason (code, name, description, sort_order) VALUES
  ('ROOROO_CONFIRM_FAILED', 'RooRoo confirm failed', 'Confirm call still failing after retries', 3),
  ('CONFIRM_MISMATCH', 'Confirm mismatch', 'Roo Confirm response does not match the original record', 4);
