-- A credit on Integral is ONE call, and its answer is the confirmation.
--
-- The v0.7 design modelled RooRoo as two steps: a create call, then a confirm call whose response
-- ("Roo Confirm") is the record a deposit is matched against. `stp.check_match` therefore only
-- accepts a `rooroo_record` whose call is a CONFIRM_DEPOSIT (source CONFIRM_RESPONSE) or a
-- QUERY_DEPOSIT (source MANUAL_QUERY).
--
-- Integral has no second step. The saved responses in the UAT collection (2026-10-13) show that
-- `depositAmount` answers `{ status: "OK", ccy, balance, available, transactionId }` in the same
-- call: that answer is the proof the money moved. The read-back we planned (`accountEvents`) is
-- both unnecessary for that and not permitted on the UAT account.
--
-- So the record of a credit can now come from the CREATE_DEPOSIT call itself. This adds a source
-- for it and lets `check_match` accept exactly that pairing — a TRANSFER_RESPONSE record must
-- point at a CREATE_DEPOSIT call — and nothing else. Every other rule in the function is
-- unchanged: same ledger, currency and amount as the deposit, a successful call on the same
-- deposit, our reference if it was recorded, and never a FAILED deposit.

-- migrate:up

INSERT INTO stp.dict_rooroo_source (code, name, description, sort_order) VALUES
  ('TRANSFER_RESPONSE', 'Transfer response',
   'The answer to the deposit call itself: Integral confirms a credit in the same call', 3);

CREATE OR REPLACE FUNCTION stp.check_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d stp.deposit_transaction; r stp.rooroo_record; c stp.rooroo_call_log;
BEGIN
  IF NEW.match_status = 'MATCHED' THEN
    SELECT * INTO d FROM stp.deposit_transaction WHERE txn_id = NEW.txn_id FOR SHARE;
    SELECT * INTO r FROM stp.rooroo_record WHERE rooroo_record_id = NEW.rooroo_record_id;
    SELECT * INTO c FROM stp.rooroo_call_log WHERE call_id = r.call_id;
    IF d.rooroo_user_id IS DISTINCT FROM r.rooroo_user_id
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

CREATE OR REPLACE FUNCTION stp.check_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d stp.deposit_transaction; r stp.rooroo_record; c stp.rooroo_call_log;
BEGIN
  IF NEW.match_status = 'MATCHED' THEN
    SELECT * INTO d FROM stp.deposit_transaction WHERE txn_id = NEW.txn_id FOR SHARE;
    SELECT * INTO r FROM stp.rooroo_record WHERE rooroo_record_id = NEW.rooroo_record_id;
    SELECT * INTO c FROM stp.rooroo_call_log WHERE call_id = r.call_id;
    IF d.rooroo_user_id IS DISTINCT FROM r.rooroo_user_id
       OR d.currency <> r.currency
       OR d.amount <> r.amount THEN
      RAISE EXCEPTION 'RooRoo record % does not agree with deposit %', r.rooroo_deposit_id, d.txn_id;
    END IF;
    IF c.txn_id <> d.txn_id OR c.result <> 'SUCCESS'
       OR (r.source = 'CONFIRM_RESPONSE' AND c.call_type <> 'CONFIRM_DEPOSIT')
       OR (r.source = 'MANUAL_QUERY' AND c.call_type <> 'QUERY_DEPOSIT')
       OR (r.external_ref IS NOT NULL AND r.external_ref <> d.txn_id::text)
       OR d.status = 'FAILED' THEN
      RAISE EXCEPTION 'RooRoo record % is not a valid credit for deposit %', r.rooroo_deposit_id, d.txn_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Fails, correctly, if any record already uses the source: those rows cannot be explained
-- without it, and the append-only table cannot be rewritten.
DELETE FROM stp.dict_rooroo_source WHERE code = 'TRANSFER_RESPONSE';
