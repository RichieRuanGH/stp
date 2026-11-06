-- migrate:up

-- Withdrawals entered by hand, debited from the customer's RooRooEx account (下分).
--
-- Design: docs/superpowers/specs/2026-11-05-withdrawal-manual-entry-design.md.
--
-- Separate from the deposit tables on purpose: `stp.rooroo_call_log` and `stp.rooroo_record` point
-- at `stp.deposit_transaction`, so a debit cannot be recorded in them. A withdrawal therefore has
-- its own order table, status history and call log; the confirmation (RooRooEx's own id and the
-- balance after) lives on the order, because there is no record to pair it with.

-- 1. Order status ------------------------------------------------------------------------------

CREATE TABLE stp.dict_withdrawal_status (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  sort_order   smallint NOT NULL
);
INSERT INTO stp.dict_withdrawal_status VALUES
  ('PENDING',      'Pending',      'Entered (and approved, if that is required); not yet sent to RooRooEx', 1),
  ('PROCESSING',   'Processing',   'Being sent to RooRooEx; the attempt has been claimed',                 2),
  ('DONE',         'Done',         'RooRooEx confirmed the debit',                                         3),
  ('FAILED',       'Failed',       'Refused by RooRooEx, or never sent; nothing was debited',              4),
  ('NEEDS_REVIEW', 'Needs review', 'Outcome unknown or unconfirmed; never resent; funds stay reserved until an operator resolves it', 5);

-- 2. The order ---------------------------------------------------------------------------------

CREATE TABLE stp.withdrawal_transaction (
  withdrawal_id           uuid PRIMARY KEY,                 -- UUIDv7 from the application
  external_transaction_id text NOT NULL CHECK (external_transaction_id ~ '^[A-Za-z0-9_.-]{1,64}$'),
  idempotency_key         text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  customer_id             uuid NOT NULL REFERENCES customer.customer (customer_id) ON DELETE RESTRICT,
  -- The RooRooEx account debited, copied from the customer when the order is stored and then fixed.
  ledger_provider         text NOT NULL,
  ledger_cpty_org         text NOT NULL,
  ledger_cpty_account     text NOT NULL,
  currency                text NOT NULL CHECK (currency = btrim(currency) AND currency <> ''),
  amount                  numeric(38,18) NOT NULL CHECK (amount > 0),
  note                    text,
  status                  text NOT NULL REFERENCES stp.dict_withdrawal_status (code) ON DELETE RESTRICT,
  failure_reason          text,
  attempt_count           smallint NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  -- What the check at entry saw: RooRooEx's available balance, what was already reserved, and when.
  rooroo_available        numeric(38,18) NOT NULL,
  reserved_amount         numeric(38,18) NOT NULL CHECK (reserved_amount >= 0),
  checked_at              timestamptz NOT NULL,
  -- RooRooEx's confirmation.
  rooroo_transaction_id   text,
  balance_after           numeric(38,18),
  available_after         numeric(38,18),
  request_body            jsonb NOT NULL,                   -- the entry as submitted (evidence)
  entered_by              uuid NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  approval_request_id     uuid REFERENCES iam.approval_request (request_id) ON DELETE RESTRICT,
  approved_by             uuid REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  -- Set only when an operator resolves a NEEDS_REVIEW order.
  resolved_by             uuid REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  resolved_at             timestamptz,
  resolution_note         text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_failure_reason CHECK (
    (status IN ('FAILED', 'NEEDS_REVIEW')) = (failure_reason IS NOT NULL)
    AND (failure_reason IS NULL OR btrim(failure_reason) <> '')),
  CONSTRAINT ck_resolution CHECK (
    (resolved_by IS NULL) = (resolved_at IS NULL)
    AND (resolved_by IS NULL) = (resolution_note IS NULL)
    AND (resolved_by IS NULL OR (status IN ('DONE', 'FAILED') AND char_length(btrim(resolution_note)) >= 5))),
  CONSTRAINT ck_done_has_id CHECK (
    status <> 'DONE' OR rooroo_transaction_id IS NOT NULL OR resolved_by IS NOT NULL),
  CONSTRAINT ck_withdrawal_approval CHECK (
    (approval_request_id IS NULL) = (approved_by IS NULL)
    AND (approved_by IS NULL OR approved_by <> entered_by))
);
CREATE UNIQUE INDEX ux_withdrawal_external_id ON stp.withdrawal_transaction (lower(external_transaction_id));
CREATE UNIQUE INDEX ux_withdrawal_idempotency ON stp.withdrawal_transaction (idempotency_key);
-- The reservation query: what a customer still has in flight, by currency.
CREATE INDEX ix_withdrawal_reserving ON stp.withdrawal_transaction (customer_id, currency)
  WHERE status IN ('PENDING', 'PROCESSING', 'NEEDS_REVIEW');
CREATE INDEX ix_withdrawal_customer ON stp.withdrawal_transaction (customer_id, created_at DESC);
CREATE INDEX ix_withdrawal_status ON stp.withdrawal_transaction (status, created_at DESC);
CREATE INDEX ix_withdrawal_entered_by ON stp.withdrawal_transaction (entered_by);
CREATE INDEX ix_withdrawal_approval ON stp.withdrawal_transaction (approval_request_id) WHERE approval_request_id IS NOT NULL;
CREATE INDEX ix_withdrawal_approved_by ON stp.withdrawal_transaction (approved_by) WHERE approved_by IS NOT NULL;
CREATE INDEX ix_withdrawal_resolved_by ON stp.withdrawal_transaction (resolved_by) WHERE resolved_by IS NOT NULL;

-- Who may enter, and (when the policy says so) only together with an approved request.
CREATE FUNCTION stp.withdrawal_check_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT iam.has_permission(NEW.entered_by, 'WITHDRAWAL_ENTRY') THEN
    RAISE EXCEPTION 'user % may not enter withdrawals', NEW.entered_by USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF iam.approval_required('WITHDRAWAL_ENTRY') AND NOT EXISTS (
       SELECT 1 FROM iam.approval_request a
        WHERE a.request_id = NEW.approval_request_id AND a.status = 'APPROVED'
          AND a.decided_txid = txid_current() AND a.request_type = 'WITHDRAWAL_ENTRY'
          AND a.requested_by = NEW.entered_by AND a.decided_by = NEW.approved_by
          AND a.proposed_data ->> 'event_id' = NEW.idempotency_key) THEN
    RAISE EXCEPTION 'WITHDRAWAL_ENTRY needs a matching request approved in this transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_withdrawal_check_insert BEFORE INSERT ON stp.withdrawal_transaction
  FOR EACH ROW EXECUTE FUNCTION stp.withdrawal_check_insert();

-- DONE and FAILED are final. NEEDS_REVIEW can only be resolved (to DONE or FAILED) by a person
-- who holds WITHDRAWAL_RESOLVE. What was asked for and checked at entry never changes.
CREATE FUNCTION stp.withdrawal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('DONE', 'FAILED') THEN
    RAISE EXCEPTION 'withdrawal % is final (%)', OLD.withdrawal_id, OLD.status;
  END IF;
  IF NEW.external_transaction_id IS DISTINCT FROM OLD.external_transaction_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ledger_provider IS DISTINCT FROM OLD.ledger_provider
     OR NEW.ledger_cpty_org IS DISTINCT FROM OLD.ledger_cpty_org
     OR NEW.ledger_cpty_account IS DISTINCT FROM OLD.ledger_cpty_account
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.rooroo_available IS DISTINCT FROM OLD.rooroo_available
     OR NEW.reserved_amount IS DISTINCT FROM OLD.reserved_amount
     OR NEW.checked_at IS DISTINCT FROM OLD.checked_at
     OR NEW.request_body IS DISTINCT FROM OLD.request_body
     OR NEW.entered_by IS DISTINCT FROM OLD.entered_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'withdrawal % cannot change after it is stored', OLD.withdrawal_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status = 'PROCESSING')
    OR (OLD.status = 'PROCESSING' AND NEW.status IN ('DONE', 'FAILED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'NEEDS_REVIEW' AND NEW.status IN ('DONE', 'FAILED'))) THEN
    RAISE EXCEPTION 'illegal withdrawal status transition % -> %', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'NEEDS_REVIEW' THEN
    IF NEW.resolved_by IS NULL OR NOT iam.has_permission(NEW.resolved_by, 'WITHDRAWAL_RESOLVE') THEN
      RAISE EXCEPTION 'user % may not resolve withdrawals', NEW.resolved_by USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_withdrawal_guard BEFORE UPDATE ON stp.withdrawal_transaction
  FOR EACH ROW EXECUTE FUNCTION stp.withdrawal_guard();

-- 3. Status history ----------------------------------------------------------------------------

CREATE TABLE stp.withdrawal_status_history (
  history_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  withdrawal_id  uuid NOT NULL REFERENCES stp.withdrawal_transaction (withdrawal_id) ON DELETE RESTRICT,
  from_status    text REFERENCES stp.dict_withdrawal_status (code) ON DELETE RESTRICT,   -- null on the first row
  to_status      text NOT NULL REFERENCES stp.dict_withdrawal_status (code) ON DELETE RESTRICT,
  changed_by     uuid NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT, -- SYSTEM for automatic changes
  reason         text,
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_withdrawal_history ON stp.withdrawal_status_history (withdrawal_id, changed_at);
CREATE INDEX ix_withdrawal_history_by ON stp.withdrawal_status_history (changed_by);
CREATE TRIGGER trg_withdrawal_history_append_only BEFORE UPDATE OR DELETE ON stp.withdrawal_status_history
  FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();
CREATE TRIGGER trg_withdrawal_history_no_truncate BEFORE TRUNCATE ON stp.withdrawal_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

-- 4. RooRooEx call log -------------------------------------------------------------------------

CREATE TABLE stp.withdrawal_rooroo_call (
  call_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  withdrawal_id  uuid NOT NULL REFERENCES stp.withdrawal_transaction (withdrawal_id) ON DELETE RESTRICT,
  attempt_no     smallint NOT NULL CHECK (attempt_no >= 1),
  endpoint       text NOT NULL,
  request_body   jsonb NOT NULL,                  -- as sent, without the password and the OTP
  response_body  jsonb,                           -- null when no answer arrived
  http_status    smallint CHECK (http_status BETWEEN 100 AND 599),
  result         text NOT NULL REFERENCES stp.dict_call_result (code) ON DELETE RESTRICT,
  error_message  text,
  called_at      timestamptz NOT NULL DEFAULT now(),
  duration_ms    integer NOT NULL CHECK (duration_ms >= 0),
  CONSTRAINT uq_withdrawal_call UNIQUE (withdrawal_id, attempt_no, endpoint),
  CONSTRAINT ck_withdrawal_call_error CHECK ((result = 'SUCCESS') = (error_message IS NULL))
);
CREATE INDEX ix_withdrawal_call_order ON stp.withdrawal_rooroo_call (withdrawal_id, call_id);
CREATE INDEX ix_withdrawal_call_result ON stp.withdrawal_rooroo_call (result, called_at);
CREATE TRIGGER trg_withdrawal_call_append_only BEFORE UPDATE OR DELETE ON stp.withdrawal_rooroo_call
  FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();
CREATE TRIGGER trg_withdrawal_call_no_truncate BEFORE TRUNCATE ON stp.withdrawal_rooroo_call
  FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

-- 5. Entry lock: one person at a time enters a withdrawal for a customer -----------------------

CREATE TABLE stp.withdrawal_entry_lock (
  customer_id      uuid PRIMARY KEY REFERENCES customer.customer (customer_id) ON DELETE CASCADE,
  session_token    uuid NOT NULL,
  held_by          uuid NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  acquired_at      timestamptz NOT NULL,
  renewed_at       timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,             -- lease: last renewal + 2 minutes, never past hard_expires_at
  hard_expires_at  timestamptz NOT NULL,             -- acquired_at + 10 minutes; renewing cannot pass it
  CONSTRAINT ck_entry_lock_times CHECK (hard_expires_at > acquired_at AND expires_at <= hard_expires_at)
);
CREATE UNIQUE INDEX ux_entry_lock_token ON stp.withdrawal_entry_lock (session_token);
CREATE INDEX ix_entry_lock_held_by ON stp.withdrawal_entry_lock (held_by);

-- 6. A balance from a debit's answer has no deposit record to name ------------------------------

ALTER TABLE stp.ledger_balance DROP CONSTRAINT ck_ledger_balance_record;
ALTER TABLE stp.ledger_balance
  ADD CONSTRAINT ck_ledger_balance_record CHECK ((source = 'DEPOSIT') = (source_record_id IS NOT NULL));

-- 7. Permissions and approval type -------------------------------------------------------------

INSERT INTO iam.dict_permission_group VALUES
  ('WITHDRAWAL', 'Withdrawals', 'Enter withdrawals by hand, approve them, resolve unconfirmed ones', 6);
INSERT INTO iam.permission VALUES
  ('WITHDRAWAL_ENTRY',   'WITHDRAWAL', 'Enter withdrawals',   'Enter a withdrawal by hand, take over or unlock a customer''s entry lock', 1),
  ('WITHDRAWAL_APPROVE', 'WITHDRAWAL', 'Approve withdrawals', 'Approve or reject a manual withdrawal entered by someone else',            2),
  ('WITHDRAWAL_RESOLVE', 'WITHDRAWAL', 'Resolve withdrawals', 'Close a withdrawal whose outcome was unknown: confirm debited or not debited', 3);
INSERT INTO iam.role_permission (role_id, permission_code, granted_by)
SELECT r.role_id, p.code, '00000000-0000-7000-8000-000000000001'::uuid
  FROM (VALUES ('00000000-0000-7000-8000-000000000101'::uuid), ('00000000-0000-7000-8000-000000000102'::uuid)) AS r (role_id)
  CROSS JOIN (VALUES ('WITHDRAWAL_ENTRY'), ('WITHDRAWAL_APPROVE'), ('WITHDRAWAL_RESOLVE')) AS p (code);
-- A change to role_permission only commits together with an audit event naming the table.
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id, object_table, object_id, after_data)
VALUES ('DATA_CHANGE', 'RECORD_CREATED', 'SUCCESS', '00000000-0000-7000-8000-000000000001',
        'migration-20261105000020', 'iam.role_permission', 'WITHDRAWAL_*',
        '{"granted": ["WITHDRAWAL_ENTRY", "WITHDRAWAL_APPROVE", "WITHDRAWAL_RESOLVE"], "roles": ["ADMIN", "OPERATOR"]}'::jsonb);

INSERT INTO iam.dict_request_type VALUES
  ('WITHDRAWAL_ENTRY', 'Manual withdrawal',
   'Enter a withdrawal by hand; approving it stores the order and sends the debit to RooRooEx',
   'WITHDRAWAL_ENTRY', 'WITHDRAWAL_APPROVE', 12);
UPDATE iam.dict_request_type SET description = 'Enter a deposit by hand' WHERE code = 'MANUAL_ENTRY';
INSERT INTO iam.approval_policy (request_type, mode, updated_by)
VALUES ('WITHDRAWAL_ENTRY', 'LOG_ONLY', '00000000-0000-7000-8000-000000000001');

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
    WHEN 'WITHDRAWAL_ENTRY'        THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND before_data IS NULL AND proposed_data ?& ARRAY['event_id', 'payload']
    ELSE false END);

-- At most one open request per entry, so a double-click cannot queue the same withdrawal twice.
CREATE UNIQUE INDEX ux_request_pending_withdrawal ON iam.approval_request ((proposed_data ->> 'event_id'))
  WHERE status = 'PENDING' AND request_type = 'WITHDRAWAL_ENTRY';

-- 8. Audit events ------------------------------------------------------------------------------

INSERT INTO audit.dict_event_type VALUES
  ('WITHDRAWAL_ENTERED',          'DATA_CHANGE', 'Withdrawal entered',        'An operator entered a withdrawal in the console; after_data holds the entry and the balance check', true,  60),
  ('WITHDRAWAL_ROOROO_CALLED',    'DATA_CHANGE', 'Withdrawal sent',           'The debit is about to be sent to RooRooEx; the external transaction id is fixed from here',       false, 61),
  ('WITHDRAWAL_DONE',             'DATA_CHANGE', 'Withdrawal done',           'RooRooEx confirmed the debit',                                                                      false, 62),
  ('WITHDRAWAL_FAILED',           'DATA_CHANGE', 'Withdrawal failed',         'RooRooEx refused the debit, or it was never sent; nothing was debited',                             false, 63),
  ('WITHDRAWAL_NEEDS_REVIEW',     'DATA_CHANGE', 'Withdrawal needs review',   'The outcome of the debit is unknown or unconfirmed; it is not resent',                              false, 64),
  ('WITHDRAWAL_RESOLVED',         'DATA_CHANGE', 'Withdrawal resolved',       'An operator closed a withdrawal that needed review: confirmed debited or not debited',              true,  65),
  ('WITHDRAWAL_LOCK_TAKEN_OVER',  'DATA_CHANGE', 'Entry lock taken over',     'An operator took over a customer''s withdrawal entry lock from another operator; detail names both', true,  66),
  ('WITHDRAWAL_LOCK_UNLOCKED',    'DATA_CHANGE', 'Entry lock unlocked',       'An operator removed a customer''s withdrawal entry lock',                                           true,  67);

-- migrate:down


DROP INDEX iam.ux_request_pending_withdrawal;
DELETE FROM iam.approval_request WHERE request_type = 'WITHDRAWAL_ENTRY';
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
DELETE FROM iam.approval_policy WHERE request_type = 'WITHDRAWAL_ENTRY';
DELETE FROM iam.dict_request_type WHERE code = 'WITHDRAWAL_ENTRY';
UPDATE iam.dict_request_type SET description = 'Enter a transaction by hand (a deposit now; withdrawals when they exist)' WHERE code = 'MANUAL_ENTRY';

-- The built-in ADMIN role is protected from losing permissions; that guard is lifted for this one delete.
ALTER TABLE iam.role_permission DISABLE TRIGGER trg_role_permission_admin;
DELETE FROM iam.role_permission WHERE permission_code LIKE 'WITHDRAWAL\_%';
ALTER TABLE iam.role_permission ENABLE TRIGGER trg_role_permission_admin;
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id, object_table, object_id, after_data)
VALUES ('DATA_CHANGE', 'RECORD_UPDATED', 'SUCCESS', '00000000-0000-7000-8000-000000000001',
        'migration-20261105000020-down', 'iam.role_permission', 'WITHDRAWAL_*', '{"revoked": "WITHDRAWAL_*"}'::jsonb);
DELETE FROM iam.permission WHERE permission_code LIKE 'WITHDRAWAL\_%';
DELETE FROM iam.dict_permission_group WHERE code = 'WITHDRAWAL';

DELETE FROM stp.ledger_balance WHERE source = 'WITHDRAWAL';
ALTER TABLE stp.ledger_balance DROP CONSTRAINT ck_ledger_balance_record;
ALTER TABLE stp.ledger_balance
  ADD CONSTRAINT ck_ledger_balance_record CHECK ((source = 'REFRESH') = (source_record_id IS NULL));

DROP TABLE stp.withdrawal_entry_lock;
DROP TABLE stp.withdrawal_rooroo_call;
DROP TABLE stp.withdrawal_status_history;
DROP TABLE stp.withdrawal_transaction;
DROP FUNCTION stp.withdrawal_guard();
DROP FUNCTION stp.withdrawal_check_insert();
DROP TABLE stp.dict_withdrawal_status;

-- The audit log is append-only: event types that already have events stay in the dictionary.
DELETE FROM audit.dict_event_type t
 WHERE t.code LIKE 'WITHDRAWAL\_%'
   AND NOT EXISTS (SELECT 1 FROM audit.event_log e WHERE e.event_type = t.code);
