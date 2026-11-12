-- A credit whose answer was lost can be proved by Integral's own events.
--
-- When a deposit's answer never arrived, the system now reads Integral's `accountEvents` for the
-- deposit's external transaction id. An event found there, agreeing with the deposit, is the proof
-- of the credit: a `rooroo_record` of source EVENT_QUERY, pointing at the `QUERY_DEPOSIT` call that
-- read the events. `stp.check_match` accepts exactly that pairing, as it does the others.
--
-- `MANUAL_QUERY` stays what it was: an operator typing in an id they checked on Integral, which
-- can only close a deposit as MANUAL. An EVENT_QUERY record is read by the system itself, so it may
-- close a deposit as AUTO.

-- migrate:up

INSERT INTO stp.dict_rooroo_source (code, name, description, sort_order) VALUES
  ('EVENT_QUERY', 'Events query',
   'Found in the events Integral reported for the deposit''s external transaction id, after the answer to the credit was lost', 4);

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
       OR (r.source = 'EVENT_QUERY' AND c.call_type <> 'QUERY_DEPOSIT')
       OR (r.external_ref IS NOT NULL AND r.external_ref <> d.txn_id::text)
       OR d.status = 'FAILED' THEN
      RAISE EXCEPTION 'RooRoo record % is not a valid credit for deposit %', r.rooroo_deposit_id, d.txn_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- migrate:down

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

DELETE FROM stp.dict_rooroo_source WHERE code = 'EVENT_QUERY';
