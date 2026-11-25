-- External risk review: nothing is credited or debited on RooRooEx without the risk party's approval
-- (or a two-person local override), and every completed transfer is reported back to them.
--
-- Everything for this feature lives in ONE new schema, `risk`. The risk party gets a database role
-- (`risk_vendor`) that can read four views and INSERT into two inboxes, and nothing else. It never
-- writes `risk.risk_review`: its answers land in an inbox and the application validates them
-- (hash, status, conflicts) before they take effect, so there is one code path for every rule.
--
-- `risk` tables and views never reference `stp` or `customer`. The only reach outside is the
-- local-override trigger below, which asks `iam` whether a RISK_OVERRIDE request was approved in
-- this very transaction. Design: docs/superpowers/specs/2026-11-20-risk-review-design.md.

-- migrate:up

CREATE SCHEMA risk;

-- 1. Dictionaries ------------------------------------------------------------------------------

CREATE TABLE risk.dict_risk_status (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  sort_order   smallint NOT NULL
);
INSERT INTO risk.dict_risk_status VALUES
  ('SENT',       'Sent',       'Visible to the risk party; no decision yet',                               1),
  ('APPROVED',   'Approved',   'Released: by the risk party or by a local two-person approval',            2),
  ('REJECTED',   'Rejected',   'The risk party refused; final',                                            3),
  ('TIMEOUT',    'Timed out',  'No decision before expires_at; a late decision or a local override can still follow', 4),
  ('SUPERSEDED', 'Superseded', 'Replaced by a newer review of the same item; final',                       5);

CREATE TABLE risk.dict_decision_source (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  sort_order   smallint NOT NULL
);
INSERT INTO risk.dict_decision_source VALUES
  ('VENDOR',         'Risk party',      'Decided by the risk party through the inbox',                    1),
  ('LOCAL_APPROVAL', 'Local approval',  'Released by a two-person RISK_OVERRIDE approval after a timeout', 2);

CREATE TABLE risk.dict_inbox_result (
  code         text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  sort_order   smallint NOT NULL
);
INSERT INTO risk.dict_inbox_result VALUES
  ('APPLIED',               'Applied',               'Took effect',                                                         1),
  ('UNKNOWN_REQUEST',       'Unknown request',       'No review or report has this request_no',                             2),
  ('MISMATCH',              'Mismatch',              'The echoed hash differs from ours; not applied',                      3),
  ('CONFLICT',              'Conflict',              'Contradicts a decision already made; not applied',                    4),
  ('IGNORED_TERMINAL',      'Ignored (final)',       'The review was superseded or the item is already closed',             5),
  ('IGNORED_AFTER_LOCAL',   'Ignored (local)',       'Already released by local approval; the risk party''s answer is no longer accepted', 6),
  ('CHANNEL_DISABLED',      'Channel disabled',      'risk_policy.enabled is false; not applied',                           7),
  ('IGNORED_ALREADY_ACKED', 'Ignored (acknowledged)', 'The report was already acknowledged; not overwritten',             8);

-- 2. Policy (one row) --------------------------------------------------------------------------
-- Control settings live here, not in the environment, because they loosen or tighten the control
-- and every change must leave an audit event.

CREATE TABLE risk.risk_policy (
  policy_id                       smallint    PRIMARY KEY CHECK (policy_id = 1),
  enabled                         boolean     NOT NULL DEFAULT true,
  timeout_minutes_deposit         smallint    NOT NULL DEFAULT 15 CHECK (timeout_minutes_deposit > 0),
  timeout_minutes_withdrawal      smallint    NOT NULL DEFAULT 15 CHECK (timeout_minutes_withdrawal > 0),
  re_review_enabled               boolean     NOT NULL DEFAULT true,
  override_min_timeouts           smallint    NOT NULL DEFAULT 1 CHECK (override_min_timeouts >= 1),
  completion_ack_overdue_minutes  integer     NOT NULL DEFAULT 60 CHECK (completion_ack_overdue_minutes > 0),
  updated_at                      timestamptz NOT NULL DEFAULT now(),
  updated_by                      uuid        NOT NULL
);
CREATE CONSTRAINT TRIGGER trg_audit_risk_policy
  AFTER INSERT OR UPDATE OR DELETE ON risk.risk_policy
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE FUNCTION risk.forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;
REVOKE ALL ON FUNCTION risk.forbid_change() FROM PUBLIC;

CREATE TRIGGER trg_risk_policy_no_delete BEFORE DELETE ON risk.risk_policy
  FOR EACH ROW EXECUTE FUNCTION risk.forbid_change();
CREATE TRIGGER trg_risk_policy_no_truncate BEFORE TRUNCATE ON risk.risk_policy
  FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

INSERT INTO audit.dict_event_type VALUES
  ('RISK_POLICY_CHANGED',      'DATA_CHANGE', 'Risk policy changed',        'A control setting of the risk review changed; before_data and after_data hold it',                  true,  70),
  ('RISK_DECISION_APPLIED',    'DATA_CHANGE', 'Risk decision applied',      'A risk decision moved a deposit to Waiting Confirm or back to Processing',                           false, 71),
  ('RISK_OVERRIDE_APPROVED',   'DATA_CHANGE', 'Local release approved',     'Two people released a timed-out review locally; detail names the approval request',                 true,  72),
  ('RISK_RE_REVIEW_REQUESTED', 'DATA_CHANGE', 'Re-review requested',        'An operator sent a rejected or timed-out item for review again',                                     true,  73),
  ('RISK_ACK_DISCREPANCY',     'DATA_CHANGE', 'Completion discrepancy',     'The risk party answered a completion report with a discrepancy; nothing was changed',                false, 74),
  ('WITHDRAWAL_CANCELLED',     'DATA_CHANGE', 'Withdrawal cancelled',       'An operator cancelled a pending withdrawal that the risk review had rejected or timed out',          true,  75);

INSERT INTO risk.risk_policy (policy_id, updated_by)
VALUES (1, '00000000-0000-7000-8000-000000000001');
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id, object_table, object_id, after_data)
VALUES ('DATA_CHANGE', 'RECORD_CREATED', 'SUCCESS', '00000000-0000-7000-8000-000000000001',
        'migration-20261120000029', 'risk.risk_policy', '1',
        '{"enabled": true, "timeout_minutes_deposit": 15, "timeout_minutes_withdrawal": 15, "re_review_enabled": true, "override_min_timeouts": 1, "completion_ack_overdue_minutes": 60}'::jsonb);

-- 3. Reviews -----------------------------------------------------------------------------------
-- One row per request for approval. A deposit or withdrawal can have several over time (a re-review,
-- or a changed instruction); the older ones stay as evidence.

CREATE TABLE risk.risk_review (
  review_id            uuid        PRIMARY KEY,
  request_no           text        NOT NULL UNIQUE CHECK (request_no ~ '^\S+$'),
  -- Exactly one subject. Two uuid columns, not "type + text": text = uuid is an error in Postgres.
  deposit_txn_id       uuid,
  withdrawal_id        uuid,
  -- The instruction that was reviewed. The money gates compare these columns with the live row.
  direction            text        NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  customer_id          uuid        NOT NULL,
  ledger_provider      text        NOT NULL CHECK (btrim(ledger_provider) <> ''),
  ledger_cpty_org      text        NOT NULL CHECK (btrim(ledger_cpty_org) <> ''),
  ledger_cpty_account  text        NOT NULL CHECK (btrim(ledger_cpty_account) <> ''),
  currency             text        NOT NULL CHECK (currency = btrim(currency) AND currency <> ''),
  amount               numeric(38,18) NOT NULL CHECK (amount > 0),
  external_transaction_id text     NOT NULL CHECK (btrim(external_transaction_id) <> ''),
  payload              jsonb       NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_hash         text        NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status               text        NOT NULL REFERENCES risk.dict_risk_status (code) ON DELETE RESTRICT,
  previous_review_id   uuid        REFERENCES risk.risk_review (review_id) ON DELETE RESTRICT,
  decided_at           timestamptz,
  expires_at           timestamptz NOT NULL,
  decision_source      text        REFERENCES risk.dict_decision_source (code) ON DELETE RESTRICT,
  vendor_ref           text,
  decision_reason      text,
  approval_request_id  uuid,       -- LOCAL_APPROVAL: the iam.approval_request (no FK across schemas)
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid        NOT NULL,
  CONSTRAINT ck_review_subject   CHECK ((deposit_txn_id IS NULL) <> (withdrawal_id IS NULL)),
  CONSTRAINT ck_review_direction CHECK ((direction = 'CREDIT') = (deposit_txn_id IS NOT NULL)),
  -- A decision exists exactly for the statuses that carry one.
  CONSTRAINT ck_review_decided   CHECK (
    (status NOT IN ('APPROVED', 'REJECTED') OR (decided_at IS NOT NULL AND decision_source IS NOT NULL))
    AND (status NOT IN ('SENT', 'TIMEOUT') OR decided_at IS NULL)),
  CONSTRAINT ck_review_approved  CHECK (status <> 'APPROVED' OR
    (decision_source = 'VENDOR' AND vendor_ref IS NOT NULL AND btrim(vendor_ref) <> '')
    OR (decision_source = 'LOCAL_APPROVAL' AND approval_request_id IS NOT NULL
        AND decision_reason IS NOT NULL AND btrim(decision_reason) <> '')),
  CONSTRAINT ck_review_rejected  CHECK (status <> 'REJECTED' OR decision_source = 'VENDOR')
);
-- One live review per item. REJECTED, TIMEOUT and SUPERSEDED do not hold the slot.
CREATE UNIQUE INDEX ux_review_active_deposit ON risk.risk_review (deposit_txn_id)
  WHERE status IN ('SENT', 'APPROVED') AND deposit_txn_id IS NOT NULL;
CREATE UNIQUE INDEX ux_review_active_withdrawal ON risk.risk_review (withdrawal_id)
  WHERE status IN ('SENT', 'APPROVED') AND withdrawal_id IS NOT NULL;
CREATE INDEX ix_review_deposit ON risk.risk_review (deposit_txn_id, created_at) WHERE deposit_txn_id IS NOT NULL;
CREATE INDEX ix_review_withdrawal ON risk.risk_review (withdrawal_id, created_at) WHERE withdrawal_id IS NOT NULL;
CREATE INDEX ix_review_expiry ON risk.risk_review (expires_at) WHERE status = 'SENT';
CREATE INDEX ix_review_previous ON risk.risk_review (previous_review_id) WHERE previous_review_id IS NOT NULL;

-- Asks iam whether this request was approved in THIS transaction for exactly this review. A request
-- approved earlier, or for another review, does not count. Deliberately does NOT look at
-- iam.approval_policy: a policy set to LOG_ONLY must not let one person release alone.
CREATE FUNCTION iam.risk_override_approved(p_request_id uuid, p_review_id uuid, p_payload_hash text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM iam.approval_request a
     WHERE a.request_id = p_request_id
       AND a.request_type = 'RISK_OVERRIDE'
       AND a.status = 'APPROVED'
       AND a.decided_txid = txid_current()
       AND a.proposed_data ->> 'review_id' = p_review_id::text
       AND a.proposed_data ->> 'payload_hash' = p_payload_hash)
$$;
REVOKE ALL ON FUNCTION iam.risk_override_approved(uuid, uuid, text) FROM PUBLIC;

CREATE FUNCTION risk.review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'risk reviews are never deleted';
  END IF;
  -- The instruction and what was sent never change; only the decision fields and status move.
  IF NEW.review_id IS DISTINCT FROM OLD.review_id
     OR NEW.request_no IS DISTINCT FROM OLD.request_no
     OR NEW.deposit_txn_id IS DISTINCT FROM OLD.deposit_txn_id
     OR NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id
     OR NEW.direction IS DISTINCT FROM OLD.direction
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ledger_provider IS DISTINCT FROM OLD.ledger_provider
     OR NEW.ledger_cpty_org IS DISTINCT FROM OLD.ledger_cpty_org
     OR NEW.ledger_cpty_account IS DISTINCT FROM OLD.ledger_cpty_account
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.external_transaction_id IS DISTINCT FROM OLD.external_transaction_id
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.previous_review_id IS DISTINCT FROM OLD.previous_review_id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'the instruction of review % cannot change', OLD.review_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_source IS DISTINCT FROM OLD.decision_source
       OR NEW.vendor_ref IS DISTINCT FROM OLD.vendor_ref
       OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason
       OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
      RAISE EXCEPTION 'the decision of review % cannot change without a status change', OLD.review_id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT (
       (OLD.status = 'SENT'    AND NEW.status IN ('APPROVED', 'REJECTED', 'TIMEOUT', 'SUPERSEDED'))
    OR (OLD.status = 'TIMEOUT' AND NEW.status IN ('APPROVED', 'REJECTED', 'SUPERSEDED'))
    OR (OLD.status = 'APPROVED' AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'illegal review status transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- A local release: only after a timeout, only with a request approved in this transaction, and
  -- never for an instruction the risk party has already rejected.
  IF NEW.status = 'APPROVED' AND NEW.decision_source = 'LOCAL_APPROVAL' THEN
    IF OLD.status <> 'TIMEOUT' THEN
      RAISE EXCEPTION 'a local release needs a timed-out review (is %)', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
         SELECT 1 FROM risk.risk_review r
          WHERE r.review_id <> NEW.review_id AND r.status = 'REJECTED'
            AND r.deposit_txn_id IS NOT DISTINCT FROM NEW.deposit_txn_id
            AND r.withdrawal_id IS NOT DISTINCT FROM NEW.withdrawal_id
            AND r.direction = NEW.direction AND r.customer_id = NEW.customer_id
            AND r.currency = NEW.currency AND r.amount = NEW.amount
            AND r.external_transaction_id = NEW.external_transaction_id
            AND (r.ledger_provider, r.ledger_cpty_org, r.ledger_cpty_account)
                IS NOT DISTINCT FROM (NEW.ledger_provider, NEW.ledger_cpty_org, NEW.ledger_cpty_account)) THEN
      RAISE EXCEPTION 'the risk party rejected this instruction; it cannot be released locally'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT iam.risk_override_approved(NEW.approval_request_id, NEW.review_id, NEW.payload_hash) THEN
      RAISE EXCEPTION 'a local release needs a RISK_OVERRIDE request approved in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION risk.review_guard() FROM PUBLIC;
CREATE TRIGGER trg_review_guard BEFORE UPDATE OR DELETE ON risk.risk_review
  FOR EACH ROW EXECUTE FUNCTION risk.review_guard();
CREATE TRIGGER trg_review_no_truncate BEFORE TRUNCATE ON risk.risk_review
  FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

-- 4. Inbox for the risk party's decisions ------------------------------------------------------
-- The risk party can INSERT the six columns it owns and nothing else. This table is also the
-- inbound evidence: there is no separate message log.

CREATE TABLE risk.review_decision_inbox (
  inbox_id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- written by the risk party
  request_no        text        NOT NULL CHECK (btrim(request_no) <> ''),
  decision          text        NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
  reason            text,
  vendor_ref        text,
  payload_hash      text        NOT NULL CHECK (btrim(payload_hash) <> ''),
  vendor_event_id   text        NOT NULL CHECK (btrim(vendor_event_id) <> ''),
  -- written by us
  received_at       timestamptz NOT NULL DEFAULT now(),
  review_id         uuid        REFERENCES risk.risk_review (review_id) ON DELETE RESTRICT,
  processing_state  text        NOT NULL DEFAULT 'PENDING' CHECK (processing_state IN ('PENDING', 'DONE')),
  result            text        REFERENCES risk.dict_inbox_result (code) ON DELETE RESTRICT,
  processed_at      timestamptz,
  CONSTRAINT uq_decision_inbox_event UNIQUE (request_no, vendor_event_id),
  CONSTRAINT ck_decision_inbox_done CHECK (
    (processing_state = 'DONE') = (result IS NOT NULL AND processed_at IS NOT NULL))
);
CREATE INDEX ix_decision_inbox_pending ON risk.review_decision_inbox (inbox_id) WHERE processing_state = 'PENDING';
CREATE INDEX ix_decision_inbox_review ON risk.review_decision_inbox (review_id) WHERE review_id IS NOT NULL;

CREATE FUNCTION risk.decision_inbox_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'inbox rows are never deleted';
  END IF;
  IF NEW.inbox_id IS DISTINCT FROM OLD.inbox_id
     OR NEW.request_no IS DISTINCT FROM OLD.request_no
     OR NEW.decision IS DISTINCT FROM OLD.decision
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.vendor_ref IS DISTINCT FROM OLD.vendor_ref
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.vendor_event_id IS DISTINCT FROM OLD.vendor_event_id
     OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'what the risk party wrote cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.processing_state = 'DONE' THEN
    RAISE EXCEPTION 'inbox row % was already processed', OLD.inbox_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION risk.decision_inbox_guard() FROM PUBLIC;
CREATE TRIGGER trg_decision_inbox_guard BEFORE UPDATE OR DELETE ON risk.review_decision_inbox
  FOR EACH ROW EXECUTE FUNCTION risk.decision_inbox_guard();
CREATE TRIGGER trg_decision_inbox_no_truncate BEFORE TRUNCATE ON risk.review_decision_inbox
  FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

-- 5. Completion reports and their acknowledgements ---------------------------------------------
-- When a credit or debit is DONE on RooRooEx, one report per item goes to the risk party, who
-- confirms it. A report is a notification: nothing waits for the confirmation and nothing is undone
-- by a discrepancy.

CREATE TABLE risk.completion_report (
  report_id               uuid        PRIMARY KEY,
  review_id               uuid        NOT NULL REFERENCES risk.risk_review (review_id) ON DELETE RESTRICT,
  request_no              text        NOT NULL UNIQUE,   -- the review's request_no: how the risk party pairs them
  deposit_txn_id          uuid        UNIQUE,
  withdrawal_id           uuid        UNIQUE,
  direction               text        NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  customer_id             uuid        NOT NULL,
  ledger_provider         text        NOT NULL,
  ledger_cpty_org         text        NOT NULL,
  ledger_cpty_account     text        NOT NULL,
  currency                text        NOT NULL CHECK (currency = btrim(currency) AND currency <> ''),
  amount                  numeric(38,18) NOT NULL CHECK (amount > 0),
  external_transaction_id text        NOT NULL,
  rooroo_transaction_id   text,                          -- null when a withdrawal was closed by hand without one
  confirm_source          text        NOT NULL CHECK (btrim(confirm_source) <> ''),
  completed_at            timestamptz NOT NULL,
  report_payload          jsonb       NOT NULL CHECK (jsonb_typeof(report_payload) = 'object'),
  report_hash             text        NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  ack_state               text        NOT NULL DEFAULT 'PENDING' CHECK (ack_state IN ('PENDING', 'CONFIRMED', 'DISCREPANCY')),
  acked_at                timestamptz,
  ack_note                text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_report_subject   CHECK ((deposit_txn_id IS NULL) <> (withdrawal_id IS NULL)),
  CONSTRAINT ck_report_direction CHECK ((direction = 'CREDIT') = (deposit_txn_id IS NOT NULL)),
  CONSTRAINT ck_report_ack       CHECK ((ack_state = 'PENDING') = (acked_at IS NULL))
);
CREATE INDEX ix_report_pending ON risk.completion_report (created_at) WHERE ack_state = 'PENDING';
CREATE INDEX ix_report_review ON risk.completion_report (review_id);

CREATE FUNCTION risk.report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'completion reports are never deleted';
  END IF;
  IF NEW.report_id IS DISTINCT FROM OLD.report_id
     OR NEW.review_id IS DISTINCT FROM OLD.review_id
     OR NEW.request_no IS DISTINCT FROM OLD.request_no
     OR NEW.deposit_txn_id IS DISTINCT FROM OLD.deposit_txn_id
     OR NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id
     OR NEW.direction IS DISTINCT FROM OLD.direction
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ledger_provider IS DISTINCT FROM OLD.ledger_provider
     OR NEW.ledger_cpty_org IS DISTINCT FROM OLD.ledger_cpty_org
     OR NEW.ledger_cpty_account IS DISTINCT FROM OLD.ledger_cpty_account
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.external_transaction_id IS DISTINCT FROM OLD.external_transaction_id
     OR NEW.rooroo_transaction_id IS DISTINCT FROM OLD.rooroo_transaction_id
     OR NEW.confirm_source IS DISTINCT FROM OLD.confirm_source
     OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
     OR NEW.report_payload IS DISTINCT FROM OLD.report_payload
     OR NEW.report_hash IS DISTINCT FROM OLD.report_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a completion report cannot change after it is written; only its acknowledgement moves'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.ack_state <> 'PENDING' THEN
    RAISE EXCEPTION 'report % was already acknowledged', OLD.report_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION risk.report_guard() FROM PUBLIC;
CREATE TRIGGER trg_report_guard BEFORE UPDATE OR DELETE ON risk.completion_report
  FOR EACH ROW EXECUTE FUNCTION risk.report_guard();
CREATE TRIGGER trg_report_no_truncate BEFORE TRUNCATE ON risk.completion_report
  FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

CREATE TABLE risk.completion_ack_inbox (
  inbox_id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- written by the risk party
  request_no        text        NOT NULL CHECK (btrim(request_no) <> ''),
  ack               text        NOT NULL CHECK (ack IN ('CONFIRMED', 'DISCREPANCY')),
  reason            text,
  report_hash       text        NOT NULL CHECK (btrim(report_hash) <> ''),
  vendor_event_id   text        NOT NULL CHECK (btrim(vendor_event_id) <> ''),
  -- written by us
  received_at       timestamptz NOT NULL DEFAULT now(),
  report_id         uuid        REFERENCES risk.completion_report (report_id) ON DELETE RESTRICT,
  processing_state  text        NOT NULL DEFAULT 'PENDING' CHECK (processing_state IN ('PENDING', 'DONE')),
  result            text        REFERENCES risk.dict_inbox_result (code) ON DELETE RESTRICT,
  processed_at      timestamptz,
  CONSTRAINT uq_ack_inbox_event UNIQUE (request_no, vendor_event_id),
  CONSTRAINT ck_ack_inbox_done CHECK (
    (processing_state = 'DONE') = (result IS NOT NULL AND processed_at IS NOT NULL))
);
CREATE INDEX ix_ack_inbox_pending ON risk.completion_ack_inbox (inbox_id) WHERE processing_state = 'PENDING';
CREATE INDEX ix_ack_inbox_report ON risk.completion_ack_inbox (report_id) WHERE report_id IS NOT NULL;

CREATE FUNCTION risk.ack_inbox_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'inbox rows are never deleted';
  END IF;
  IF NEW.inbox_id IS DISTINCT FROM OLD.inbox_id
     OR NEW.request_no IS DISTINCT FROM OLD.request_no
     OR NEW.ack IS DISTINCT FROM OLD.ack
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.report_hash IS DISTINCT FROM OLD.report_hash
     OR NEW.vendor_event_id IS DISTINCT FROM OLD.vendor_event_id
     OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'what the risk party wrote cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.processing_state = 'DONE' THEN
    RAISE EXCEPTION 'inbox row % was already processed', OLD.inbox_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION risk.ack_inbox_guard() FROM PUBLIC;
CREATE TRIGGER trg_ack_inbox_guard BEFORE UPDATE OR DELETE ON risk.completion_ack_inbox
  FOR EACH ROW EXECUTE FUNCTION risk.ack_inbox_guard();
CREATE TRIGGER trg_ack_inbox_no_truncate BEFORE TRUNCATE ON risk.completion_ack_inbox
  FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

-- 6. What the risk party reads -----------------------------------------------------------------
-- Views run with their owner's rights, so the risk party needs no privilege on the tables behind
-- them. security_barrier keeps a caller's predicates from seeing rows the view hides. With
-- risk_policy.enabled = false every view is empty.

CREATE VIEW risk.v_open_review WITH (security_barrier = true) AS
SELECT r.request_no, r.direction, r.payload, r.payload_hash, r.created_at, r.expires_at,
       r.payload ->> 'resubmission_of' AS resubmission_of
  FROM risk.risk_review r
 WHERE r.status = 'SENT' AND r.expires_at > now()
   AND (SELECT p.enabled FROM risk.risk_policy p WHERE p.policy_id = 1);

CREATE VIEW risk.v_inbox_result WITH (security_barrier = true) AS
SELECT i.request_no, i.vendor_event_id, i.received_at, i.processing_state, i.result, i.processed_at
  FROM risk.review_decision_inbox i;

CREATE VIEW risk.v_completion_report WITH (security_barrier = true) AS
SELECT c.request_no, c.direction, c.currency, c.amount, c.external_transaction_id,
       c.rooroo_transaction_id, c.confirm_source, c.completed_at, c.report_hash, c.report_payload
  FROM risk.completion_report c
 WHERE c.ack_state = 'PENDING'
   AND (SELECT p.enabled FROM risk.risk_policy p WHERE p.policy_id = 1);

CREATE VIEW risk.v_completion_ack_result WITH (security_barrier = true) AS
SELECT i.request_no, i.vendor_event_id, i.received_at, i.processing_state, i.result, i.processed_at
  FROM risk.completion_ack_inbox i;

-- 7. The risk party's role ---------------------------------------------------------------------
-- Object-level grants only. Never GRANT ... ON ALL TABLES IN SCHEMA risk and never default
-- privileges: a table added later must be invisible to the risk party until someone names it here
-- (the allow-list test in apps/api/test/risk-schema.int-spec.ts fails if that ever changes).
-- The function is re-runnable, so a role created after this migration can be granted later:
--   SELECT risk.grant_vendor_access('risk_vendor');

CREATE FUNCTION risk.grant_vendor_access(p_role name) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA risk TO %I', p_role);
  EXECUTE format('GRANT SELECT ON risk.v_open_review, risk.v_inbox_result, risk.v_completion_report, risk.v_completion_ack_result TO %I', p_role);
  EXECUTE format('GRANT INSERT (request_no, decision, reason, vendor_ref, payload_hash, vendor_event_id) ON risk.review_decision_inbox TO %I', p_role);
  EXECUTE format('GRANT INSERT (request_no, ack, reason, report_hash, vendor_event_id) ON risk.completion_ack_inbox TO %I', p_role);
END $$;
REVOKE ALL ON FUNCTION risk.grant_vendor_access(name) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'risk_vendor') THEN
    PERFORM risk.grant_vendor_access('risk_vendor');
  END IF;
END $$;

-- 8. Waiting Confirm reasons -------------------------------------------------------------------

INSERT INTO stp.dict_wc_reason (code, name, description, sort_order) VALUES
  ('RISK_REJECTED', 'Risk rejected',  'The risk party refused this deposit; re-review or mark it failed', 6),
  ('RISK_TIMEOUT',  'Risk timed out', 'The risk party did not answer in time; re-review, release locally, or mark it failed', 7);

-- 9. Withdrawals: a pending order can be cancelled ---------------------------------------------
-- A withdrawal the risk review rejected or timed out stays PENDING (its reservation holds) until a
-- person re-reviews, releases or cancels it. Cancelling is PENDING -> FAILED, which was not allowed.

CREATE OR REPLACE FUNCTION stp.withdrawal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
       (OLD.status = 'PENDING' AND NEW.status IN ('PROCESSING', 'FAILED'))
    OR (OLD.status = 'PROCESSING' AND NEW.status IN ('DONE', 'FAILED', 'NEEDS_REVIEW'))
    OR (OLD.status = 'NEEDS_REVIEW' AND NEW.status IN ('DONE', 'FAILED'))) THEN
    RAISE EXCEPTION 'illegal withdrawal status transition % -> %', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'NEEDS_REVIEW' THEN
    IF NEW.resolved_by IS NULL OR NOT iam.has_permission(NEW.resolved_by, 'WITHDRAWAL_RESOLVE') THEN
      RAISE EXCEPTION 'user % may not resolve withdrawals', NEW.resolved_by USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF OLD.status = 'PENDING' AND NEW.status = 'FAILED' THEN
    IF NEW.resolved_by IS NULL OR NOT iam.has_permission(NEW.resolved_by, 'WITHDRAWAL_RESOLVE') THEN
      RAISE EXCEPTION 'user % may not cancel withdrawals', NEW.resolved_by USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- 10. Permissions and the local-release approval type ------------------------------------------

INSERT INTO iam.dict_permission_group VALUES
  ('RISK', 'Risk review', 'See risk reviews, re-review, and release a timed-out review with a second person', 7);
INSERT INTO iam.permission VALUES
  ('RISK_VIEW',             'RISK', 'View risk reviews',        'See risk reviews, completion reports and the risk settings',                             1),
  ('RISK_MANAGE',           'RISK', 'Manage risk review',       'Send a rejected or timed-out item for review again, and change the risk settings',      2),
  ('RISK_OVERRIDE_REQUEST', 'RISK', 'Request a local release',  'Ask for a timed-out review to be released locally; a second person must approve',       3),
  ('RISK_OVERRIDE_APPROVE', 'RISK', 'Approve a local release',  'Approve a local release requested by someone else',                                      4);
INSERT INTO iam.role_permission (role_id, permission_code, granted_by)
SELECT r.role_id, p.code, '00000000-0000-7000-8000-000000000001'::uuid
  FROM (VALUES ('00000000-0000-7000-8000-000000000101'::uuid)) AS r (role_id)
  CROSS JOIN (VALUES ('RISK_VIEW'), ('RISK_MANAGE'), ('RISK_OVERRIDE_REQUEST'), ('RISK_OVERRIDE_APPROVE')) AS p (code);
INSERT INTO iam.role_permission (role_id, permission_code, granted_by)
SELECT r.role_id, p.code, '00000000-0000-7000-8000-000000000001'::uuid
  FROM (VALUES ('00000000-0000-7000-8000-000000000102'::uuid)) AS r (role_id)
  CROSS JOIN (VALUES ('RISK_VIEW'), ('RISK_MANAGE'), ('RISK_OVERRIDE_REQUEST')) AS p (code);
-- A change to role_permission only commits together with an audit event naming the table.
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id, object_table, object_id, after_data)
VALUES ('DATA_CHANGE', 'RECORD_CREATED', 'SUCCESS', '00000000-0000-7000-8000-000000000001',
        'migration-20261120000029', 'iam.role_permission', 'RISK_*',
        '{"ADMIN": ["RISK_VIEW", "RISK_MANAGE", "RISK_OVERRIDE_REQUEST", "RISK_OVERRIDE_APPROVE"], "OPERATOR": ["RISK_VIEW", "RISK_MANAGE", "RISK_OVERRIDE_REQUEST"]}'::jsonb);

INSERT INTO iam.dict_request_type VALUES
  ('RISK_OVERRIDE', 'Local risk release',
   'Release a timed-out risk review locally; approving it records the release, it moves no money by itself',
   'RISK_OVERRIDE_REQUEST', 'RISK_OVERRIDE_APPROVE', 13);
-- Seeded as DUAL_APPROVAL: the on/off switch on the Access policy page for whether a local release
-- can be asked for at all (DUAL_APPROVAL = available, LOG_ONLY = off). It never changes how many
-- people are needed: the application has no one-person path and the database trigger on
-- risk.risk_review insists on an approved request either way.
INSERT INTO iam.approval_policy (request_type, mode, updated_by)
VALUES ('RISK_OVERRIDE', 'DUAL_APPROVAL', '00000000-0000-7000-8000-000000000001');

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
    WHEN 'RISK_OVERRIDE'           THEN num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND before_data IS NULL AND proposed_data ?& ARRAY['review_id', 'payload_hash', 'subject']
    ELSE false END);

-- At most one open override request per review, so a double-click cannot queue it twice.
CREATE UNIQUE INDEX ux_request_pending_risk_override ON iam.approval_request ((proposed_data ->> 'review_id'))
  WHERE status = 'PENDING' AND request_type = 'RISK_OVERRIDE';

-- migrate:down

-- Only works before the feature has been used. Once a RISK_* audit event or a RISK_OVERRIDE
-- request exists, this fails (an audit event type in use cannot be deleted, and an approval request
-- cannot be deleted at all) and the whole rollback is undone: the audit trail is never rewritten.
DROP INDEX iam.ux_request_pending_risk_override;
DELETE FROM iam.approval_request WHERE request_type = 'RISK_OVERRIDE';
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

ALTER TABLE iam.approval_policy DISABLE TRIGGER trg_approval_policy_guard;
DELETE FROM iam.approval_policy WHERE request_type = 'RISK_OVERRIDE';
ALTER TABLE iam.approval_policy ENABLE TRIGGER trg_approval_policy_guard;
DELETE FROM iam.dict_request_type WHERE code = 'RISK_OVERRIDE';

-- The built-in ADMIN role is protected from losing permissions; that guard is lifted for this one
-- delete. The audit event goes first and the deferred audit trigger is fired (SET CONSTRAINTS)
-- before the guard is switched back on: ALTER TABLE refuses a table with pending trigger events.
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id, object_table, object_id, before_data, after_data)
VALUES ('DATA_CHANGE', 'RECORD_UPDATED', 'SUCCESS', '00000000-0000-7000-8000-000000000001',
        'migration-20261120000029-down', 'iam.role_permission', 'RISK_*', '{"granted": "RISK_*"}'::jsonb, '{"revoked": "RISK_*"}'::jsonb);
ALTER TABLE iam.role_permission DISABLE TRIGGER trg_role_permission_admin;
DELETE FROM iam.role_permission WHERE permission_code LIKE 'RISK\_%';
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE iam.role_permission ENABLE TRIGGER trg_role_permission_admin;
SET CONSTRAINTS ALL DEFERRED;
DELETE FROM iam.permission WHERE permission_code LIKE 'RISK\_%';
DELETE FROM iam.dict_permission_group WHERE code = 'RISK';

-- Back to the previous guard: no PENDING -> FAILED.
CREATE OR REPLACE FUNCTION stp.withdrawal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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

DELETE FROM stp.dict_wc_reason WHERE code IN ('RISK_REJECTED', 'RISK_TIMEOUT');
DELETE FROM audit.dict_event_type WHERE code IN
  ('RISK_POLICY_CHANGED', 'RISK_DECISION_APPLIED', 'RISK_OVERRIDE_APPROVED',
   'RISK_RE_REVIEW_REQUESTED', 'RISK_ACK_DISCREPANCY', 'WITHDRAWAL_CANCELLED');

DROP FUNCTION iam.risk_override_approved(uuid, uuid, text);
DROP SCHEMA risk CASCADE;
