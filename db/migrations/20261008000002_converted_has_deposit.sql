-- Every CONVERTED raw message has exactly one deposit, and every deposit's message says so.
--
-- Richie, 2026-10-08: "原始数据存了但是Transcation中找不到具体的记录这种情况" must not happen.
--
-- The schema already guarantees three of the four directions:
--   * fk_txn_raw_channel      — a deposit cannot exist without its original message
--   * deposit_transaction_raw_message_id_key — one deposit per message, never two
--   * trg_raw_parse_failed_listed — a PARSE_FAILED message carries a raw.adaptor_error row
--
-- The missing one is `adaptor_result = 'CONVERTED'` with no deposit row. Nothing refused it, so
-- it rested on application code writing the deposit before marking the message. That is an
-- agreement between files, not a guarantee, and it is exactly the state that leaves an
-- operator holding a stored message with no transaction to point at.
--
-- RECEIVED and IGNORED legitimately have no deposit: the first has not been processed, the
-- second is a valid message that is not a completed deposit (adaptor spec §3). PARSE_FAILED
-- has none either, and carries its reason instead. So the rule is an equivalence on CONVERTED
-- alone, and it is checked in both directions — a deposit hanging off a PARSE_FAILED message
-- is as wrong as a CONVERTED message with no deposit.
--
-- DEFERRABLE INITIALLY DEFERRED, like the schema's other cross-table rules, because the two
-- rows are written in the same transaction and neither order should matter.

-- migrate:up

CREATE FUNCTION raw.check_converted_matches_deposit() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_converted  boolean;
  v_has_deposit boolean;
BEGIN
  SELECT (m.adaptor_result = 'CONVERTED') INTO v_converted
    FROM raw.raw_message m WHERE m.raw_message_id = NEW.raw_message_id;

  -- The message is not there any more, so there is nothing to be consistent with. Reached
  -- only if a message is removed in the same transaction; the foreign key covers the rest.
  IF v_converted IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS (SELECT 1 FROM stp.deposit_transaction d
                  WHERE d.raw_message_id = NEW.raw_message_id)
    INTO v_has_deposit;

  IF v_converted AND NOT v_has_deposit THEN
    RAISE EXCEPTION 'raw message % is CONVERTED but has no deposit transaction',
      NEW.raw_message_id;
  END IF;

  IF v_has_deposit AND NOT v_converted THEN
    RAISE EXCEPTION 'raw message % has a deposit transaction but is not CONVERTED',
      NEW.raw_message_id;
  END IF;

  RETURN NULL;
END $$;

COMMENT ON FUNCTION raw.check_converted_matches_deposit() IS
  'A raw message is CONVERTED if and only if a deposit transaction exists for it.';

-- Fires when a message is stored and whenever its result changes. On INSERT the message is
-- RECEIVED and has no deposit, which satisfies the rule; the check that matters happens when
-- it is marked CONVERTED.
CREATE CONSTRAINT TRIGGER trg_raw_converted_has_deposit
  AFTER INSERT OR UPDATE OF adaptor_result ON raw.raw_message
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION raw.check_converted_matches_deposit();

-- The other direction: a deposit written against a message that is not CONVERTED.
CREATE CONSTRAINT TRIGGER trg_txn_raw_message_converted
  AFTER INSERT ON stp.deposit_transaction
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION raw.check_converted_matches_deposit();

-- migrate:down

DROP TRIGGER trg_txn_raw_message_converted ON stp.deposit_transaction;
DROP TRIGGER trg_raw_converted_has_deposit ON raw.raw_message;
DROP FUNCTION raw.check_converted_matches_deposit();
