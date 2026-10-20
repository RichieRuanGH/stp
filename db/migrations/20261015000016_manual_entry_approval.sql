-- migrate:up

-- Manual transactions can need a second person.
--
-- Decided 2026-10-15: one setting for everything an operator enters by hand. Today that is a
-- deposit; a withdrawal entered by hand will use the same request type, told apart by
-- proposed_data.kind. Default LOG_ONLY, as the other business actions: the Approval Setting page
-- switches it.
--
-- When the setting is DUAL_APPROVAL the entry is only ASKED for. The request holds the whole
-- entry (proposed_data.payload) and the idempotency key it will be stored under
-- (proposed_data.event_id); approving stores it, in the same transaction, as the maker's entry.

INSERT INTO iam.dict_request_type VALUES
  ('MANUAL_ENTRY', 'Manual transaction',
   'Enter a transaction by hand (a deposit now; withdrawals when they exist)',
   'DEPOSIT_MANUAL_ENTRY', 'DEPOSIT_APPROVE', 11);

INSERT INTO iam.approval_policy (request_type, mode, updated_by)
VALUES ('MANUAL_ENTRY', 'LOG_ONLY', '00000000-0000-7000-8000-000000000001');

ALTER TABLE iam.approval_request DROP CONSTRAINT ck_request_target;
ALTER TABLE iam.approval_request ADD CONSTRAINT ck_request_target CHECK (CASE request_type
    WHEN 'CUSTOMER_CREATE'         THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NULL     AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'CUSTOMER_UPDATE'         THEN customer_id IS NOT NULL AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NOT NULL AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'WHITELIST_CREATE'        THEN customer_id IS NOT NULL AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NULL     AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'WHITELIST_UPDATE'        THEN customer_id IS NOT NULL AND entry_id IS NOT NULL AND txn_id IS NULL     AND before_data IS NOT NULL AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'DEPOSIT_ASSIGN_CUSTOMER' THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NOT NULL AND proposed_data ? 'customer_id' AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'MANUAL_CONFIRM'          THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NOT NULL AND proposed_data ? 'rooroo_deposit_id' AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'USER_CREATE'             THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND proposed_data ?& ARRAY['user_id', 'username']
    WHEN 'USER_REACTIVATE'         THEN num_nulls(customer_id, entry_id, txn_id, role_id) = 4 AND target_user_id IS NOT NULL
    WHEN 'ROLE_GRANT'              THEN num_nulls(customer_id, entry_id, txn_id) = 3 AND target_user_id IS NOT NULL AND role_id IS NOT NULL
    WHEN 'CREDENTIAL_RESET'        THEN num_nulls(customer_id, entry_id, txn_id, role_id) = 4 AND target_user_id IS NOT NULL
    WHEN 'MANUAL_ENTRY'            THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND before_data IS NULL AND proposed_data ?& ARRAY['kind', 'event_id', 'payload']
    ELSE false END);

-- At most one open request per entry, so a double-click cannot queue the same entry twice.
CREATE UNIQUE INDEX ux_request_pending_manual_entry ON iam.approval_request ((proposed_data ->> 'event_id'))
  WHERE status = 'PENDING' AND request_type = 'MANUAL_ENTRY';

-- With the setting on DUAL_APPROVAL, a manual raw message is stored only in the transaction that
-- approved a request for it: the same maker, the same idempotency key. The service already does
-- this; the database does not take its word.
CREATE FUNCTION raw.require_manual_entry_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF iam.approval_required('MANUAL_ENTRY') AND NOT EXISTS (
       SELECT 1 FROM iam.approval_request a
       WHERE a.status = 'APPROVED' AND a.decided_txid = txid_current() AND a.request_type = 'MANUAL_ENTRY'
         AND a.requested_by = NEW.entered_by AND a.proposed_data ->> 'event_id' = NEW.event_id) THEN
    RAISE EXCEPTION 'MANUAL_ENTRY needs a matching request approved in this transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_raw_manual_approval BEFORE INSERT ON raw.raw_message
  FOR EACH ROW WHEN (NEW.channel_code = 'MANUAL') EXECUTE FUNCTION raw.require_manual_entry_approval();

-- migrate:down

DROP TRIGGER trg_raw_manual_approval ON raw.raw_message;
DROP FUNCTION raw.require_manual_entry_approval();
DROP INDEX iam.ux_request_pending_manual_entry;
DELETE FROM iam.approval_request WHERE request_type = 'MANUAL_ENTRY';
DELETE FROM iam.approval_policy WHERE request_type = 'MANUAL_ENTRY';
DELETE FROM iam.dict_request_type WHERE code = 'MANUAL_ENTRY';
ALTER TABLE iam.approval_request DROP CONSTRAINT ck_request_target;
ALTER TABLE iam.approval_request ADD CONSTRAINT ck_request_target CHECK (CASE request_type
    WHEN 'CUSTOMER_CREATE'         THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NULL     AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'CUSTOMER_UPDATE'         THEN customer_id IS NOT NULL AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NOT NULL AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'WHITELIST_CREATE'        THEN customer_id IS NOT NULL AND entry_id IS NULL     AND txn_id IS NULL     AND before_data IS NULL     AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'WHITELIST_UPDATE'        THEN customer_id IS NOT NULL AND entry_id IS NOT NULL AND txn_id IS NULL     AND before_data IS NOT NULL AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'DEPOSIT_ASSIGN_CUSTOMER' THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NOT NULL AND proposed_data ? 'customer_id' AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'MANUAL_CONFIRM'          THEN customer_id IS NULL     AND entry_id IS NULL     AND txn_id IS NOT NULL AND proposed_data ? 'rooroo_deposit_id' AND target_user_id IS NULL AND role_id IS NULL
    WHEN 'USER_CREATE'             THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND proposed_data ?& ARRAY['user_id', 'username']
    WHEN 'USER_REACTIVATE'         THEN num_nulls(customer_id, entry_id, txn_id, role_id) = 4 AND target_user_id IS NOT NULL
    WHEN 'ROLE_GRANT'              THEN num_nulls(customer_id, entry_id, txn_id) = 3 AND target_user_id IS NOT NULL AND role_id IS NOT NULL
    WHEN 'CREDENTIAL_RESET'        THEN num_nulls(customer_id, entry_id, txn_id, role_id) = 4 AND target_user_id IS NOT NULL
    ELSE false END);
