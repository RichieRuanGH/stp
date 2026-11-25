-- =====================================================================================
-- STP 数据库结构（按 schema 分类）
-- 生成日期 2026-11-23；来源：db/migrations 全部 29 个文件依次执行后的最新结构
-- 最新迁移：20261120000029_risk_review.sql
-- 内容：表、字段、默认值、主键与唯一约束、检查约束、索引、触发器、函数。字典表数据见文件末尾。
-- 顺序：1 建 schema；2 各 schema 的函数与表；3 各 schema 的主键、唯一约束、检查约束、索引、触发器；
--       4 全部外键（跨 schema 引用放在最后，保证整个文件可从头执行）。
-- =====================================================================================

SET check_function_bodies = false;

CREATE SCHEMA audit;
CREATE SCHEMA iam;
CREATE SCHEMA customer;
CREATE SCHEMA raw;
CREATE SCHEMA stp;
CREATE SCHEMA risk;


-- ======================================================================================
-- schema audit：函数与表
-- ======================================================================================

CREATE FUNCTION audit.chain_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'audit'
    AS $$
DECLARE h audit.chain_head;
BEGIN
  SELECT * INTO h FROM audit.chain_head WHERE head_id = 1 FOR UPDATE;
  NEW.event_id    := h.last_event_id + 1;
  NEW.occurred_at := clock_timestamp();
  NEW.txid        := txid_current();
  NEW.prev_hash   := h.last_hash;
  NEW.row_hash    := sha256(NEW.prev_hash || convert_to(audit.event_content(NEW), 'UTF8'));
  UPDATE audit.chain_head SET last_event_id = NEW.event_id, last_hash = NEW.row_hash WHERE head_id = 1;
  RETURN NEW;
END $$;

CREATE FUNCTION audit.check_actor() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.actor_user_id = '00000000-0000-7000-8000-000000000001'
     AND (SELECT human_only FROM audit.dict_event_type WHERE code = NEW.event_type) THEN
    RAISE EXCEPTION 'event % can only be recorded for a human user', NEW.event_type;
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE audit.event_log (
    event_id bigint NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    txid bigint NOT NULL,
    category text NOT NULL,
    event_type text NOT NULL,
    outcome text NOT NULL,
    actor_user_id uuid,
    attempted_username text,
    session_id uuid,
    client_ip inet,
    user_agent text,
    request_id text NOT NULL,
    object_table text,
    object_id text,
    approval_request_id uuid,
    before_data jsonb,
    after_data jsonb,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL,
    prev_hash bytea NOT NULL,
    row_hash bytea NOT NULL,
    CONSTRAINT ck_event_actor CHECK (((actor_user_id IS NOT NULL) OR ((event_type = 'LOGIN_FAILED'::text) AND (attempted_username IS NOT NULL)))),
    CONSTRAINT ck_event_approval CHECK (((event_type !~~ 'APPROVAL\_%'::text) OR (approval_request_id IS NOT NULL))),
    CONSTRAINT ck_event_change_data CHECK (((event_type <> ALL (ARRAY['RECORD_CREATED'::text, 'RECORD_UPDATED'::text])) OR (after_data IS NOT NULL))),
    CONSTRAINT ck_event_change_object CHECK (((category <> 'DATA_CHANGE'::text) OR (object_table IS NOT NULL))),
    CONSTRAINT ck_event_object CHECK (((object_table IS NULL) = (object_id IS NULL))),
    CONSTRAINT ck_event_session CHECK ((((event_type <> ALL (ARRAY['LOGIN_SUCCEEDED'::text, 'LOGOUT'::text, 'SESSION_ENDED'::text])) AND (category <> 'DATA_VIEW'::text)) OR (session_id IS NOT NULL))),
    CONSTRAINT ck_event_update_data CHECK (((event_type <> ALL (ARRAY['RECORD_UPDATED'::text, 'RECORD_DELETED'::text])) OR (before_data IS NOT NULL))),
    CONSTRAINT event_log_object_table_check CHECK ((object_table ~ '^[a-z_]+\.[a-z_]+$'::text)),
    CONSTRAINT event_log_prev_hash_check CHECK ((octet_length(prev_hash) = 32)),
    CONSTRAINT event_log_request_id_check CHECK ((btrim(request_id) <> ''::text)),
    CONSTRAINT event_log_row_hash_check CHECK ((octet_length(row_hash) = 32))
);

CREATE FUNCTION audit.event_content(e audit.event_log) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_array(
    e.event_id, to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), e.txid,
    e.category, e.event_type, e.outcome, e.actor_user_id, e.attempted_username,
    e.session_id, host(e.client_ip), e.user_agent, e.request_id,
    e.object_table, e.object_id, e.approval_request_id,
    e.before_data, e.after_data, e.detail)::text
$$;

CREATE FUNCTION audit.protect_chain_head() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.last_event_id <> OLD.last_event_id + 1 THEN
    RAISE EXCEPTION 'audit.chain_head only moves forward one event at a time';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION audit.require_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM audit.event_log
                 WHERE txid = txid_current() AND object_table = TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME) THEN
    RAISE EXCEPTION 'change to %.% has no audit event in this transaction', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION audit.verify_chain(from_id bigint DEFAULT 1, to_id bigint DEFAULT NULL::bigint) RETURNS bigint
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE e audit.event_log; expected_prev bytea; expected_id bigint := from_id; h audit.chain_head;
BEGIN
  IF from_id = 1 THEN
    expected_prev := '\x0000000000000000000000000000000000000000000000000000000000000000';
  ELSE
    SELECT row_hash INTO expected_prev FROM audit.event_log WHERE event_id = from_id - 1;
  END IF;
  FOR e IN SELECT * FROM audit.event_log
           WHERE event_id >= from_id AND (to_id IS NULL OR event_id <= to_id) ORDER BY event_id LOOP
    IF e.event_id <> expected_id OR e.prev_hash IS DISTINCT FROM expected_prev
       OR e.row_hash <> sha256(e.prev_hash || convert_to(audit.event_content(e), 'UTF8')) THEN
      RETURN e.event_id;
    END IF;
    expected_prev := e.row_hash;
    expected_id := expected_id + 1;
  END LOOP;
  IF to_id IS NULL THEN
    SELECT * INTO h FROM audit.chain_head;
    IF h.last_event_id <> expected_id - 1 OR h.last_hash IS DISTINCT FROM expected_prev THEN
      RETURN expected_id;   -- rows missing at the end
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE TABLE audit.chain_anchor (
    anchor_id bigint NOT NULL,
    last_event_id bigint NOT NULL,
    last_row_hash bytea NOT NULL,
    external_ref text NOT NULL,
    anchored_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chain_anchor_external_ref_check CHECK ((btrim(external_ref) <> ''::text))
);

ALTER TABLE audit.chain_anchor ALTER COLUMN anchor_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME audit.chain_anchor_anchor_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE audit.chain_head (
    head_id smallint DEFAULT 1 NOT NULL,
    last_event_id bigint NOT NULL,
    last_hash bytea NOT NULL,
    CONSTRAINT chain_head_head_id_check CHECK ((head_id = 1)),
    CONSTRAINT chain_head_last_event_id_check CHECK ((last_event_id >= 0)),
    CONSTRAINT chain_head_last_hash_check CHECK ((octet_length(last_hash) = 32))
);

CREATE TABLE audit.dict_event_category (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE audit.dict_event_type (
    code text NOT NULL,
    category text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    human_only boolean NOT NULL,
    sort_order smallint NOT NULL,
    CONSTRAINT dict_event_type_code_check CHECK ((code ~ '^[A-Z][A-Z0-9_]{2,63}$'::text))
);

CREATE TABLE audit.dict_outcome (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);


-- ======================================================================================
-- schema iam：函数与表
-- ======================================================================================

CREATE FUNCTION iam.approval_required(p_type text) RETURNS boolean
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE p iam.approval_policy;
BEGIN
  SELECT * INTO p FROM iam.approval_policy WHERE request_type = p_type;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no approval policy for request type %', p_type;
  END IF;
  RETURN p.mode = 'DUAL_APPROVAL' OR p.updated_at = now();
END $$;

CREATE FUNCTION iam.approved_for_user(p_types text[], p_user uuid) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM iam.approval_request a
    WHERE a.status = 'APPROVED' AND a.decided_txid = txid_current() AND a.request_type = ANY (p_types)
      AND (a.target_user_id = p_user OR (a.request_type = 'USER_CREATE' AND a.proposed_data ->> 'user_id' = p_user::text)))
$$;

CREATE FUNCTION iam.bootstrap_open() RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT (SELECT count(*) FROM iam.user_role ur
          JOIN iam.role r USING (role_id)
          JOIN iam.user_account u USING (user_id)
          WHERE r.role_code = 'ADMIN' AND u.status = 'ACTIVE' AND u.user_type = 'HUMAN') < 2
$$;

CREATE FUNCTION iam.check_admin_exists() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (SELECT count(*) FROM iam.user_role ur
      JOIN iam.role r USING (role_id)
      JOIN iam.user_account u USING (user_id)
      WHERE r.role_code = 'ADMIN' AND u.status = 'ACTIVE' AND u.user_type = 'HUMAN') < 2 THEN
    RAISE EXCEPTION 'at least two active Admins must remain';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION iam.check_allowlist_not_empty() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.security_policy WHERE ip_allowlist_enabled)
     AND NOT EXISTS (SELECT 1 FROM iam.ip_allowlist WHERE enabled) THEN
    RAISE EXCEPTION 'IP allowlist is switched on but has no enabled range';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION iam.check_new_request() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.status <> 'PENDING' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decided_txid IS NOT NULL THEN
    RAISE EXCEPTION 'a new approval request must be PENDING and undecided';
  END IF;
  IF NOT iam.has_permission(NEW.requested_by,
       (SELECT maker_permission FROM iam.dict_request_type WHERE code = NEW.request_type)) THEN
    RAISE EXCEPTION 'user % may not request %', NEW.requested_by, NEW.request_type;
  END IF;
  NEW.requested_at := now();
  NEW.expires_at := now() + make_interval(hours => (SELECT approval_expiry_hours FROM iam.security_policy));  -- NULL hours give NULL
  RETURN NEW;
END $$;

CREATE FUNCTION iam.credential_request_type(p_user uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM iam.user_account u WHERE u.user_id = p_user AND u.created_at = now())
              THEN 'USER_CREATE' ELSE 'CREDENTIAL_RESET' END
$$;

CREATE FUNCTION iam.end_sessions_on_disable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE iam.session SET ended_at = now(), end_reason = 'USER_DISABLED'
  WHERE user_id = NEW.user_id AND ended_at IS NULL;
  RETURN NULL;
END $$;

CREATE FUNCTION iam.guard_approval_policy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'iam.approval_policy rows cannot be deleted';
  END IF;
  IF NEW.request_type <> OLD.request_type THEN
    RAISE EXCEPTION 'request_type of an approval policy row cannot change';
  END IF;
  IF NOT iam.has_permission(NEW.updated_by, 'SECURITY_POLICY_MANAGE') THEN
    RAISE EXCEPTION 'user % may not change approval settings', NEW.updated_by USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE FUNCTION iam.guard_request() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'approval requests cannot be deleted';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'approval request % is already %', OLD.request_id, OLD.status;
  END IF;
  IF (NEW.request_id, NEW.request_type, NEW.customer_id, NEW.entry_id, NEW.txn_id, NEW.target_user_id, NEW.role_id,
      NEW.before_data, NEW.proposed_data, NEW.reason, NEW.requested_by, NEW.requested_at, NEW.expires_at)
     IS DISTINCT FROM
     (OLD.request_id, OLD.request_type, OLD.customer_id, OLD.entry_id, OLD.txn_id, OLD.target_user_id, OLD.role_id,
      OLD.before_data, OLD.proposed_data, OLD.reason, OLD.requested_by, OLD.requested_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'only the decision of an approval request can change';
  END IF;
  IF NEW.status = 'EXPIRED' AND (OLD.expires_at IS NULL OR now() < OLD.expires_at) THEN
    RAISE EXCEPTION 'approval request % has not expired yet', OLD.request_id;
  END IF;
  IF NEW.status = 'APPROVED' AND OLD.expires_at IS NOT NULL AND now() >= OLD.expires_at THEN
    RAISE EXCEPTION 'approval request % has expired', OLD.request_id;
  END IF;
  IF NEW.status IN ('APPROVED', 'REJECTED') AND NOT iam.has_permission(NEW.decided_by,
       (SELECT approve_permission FROM iam.dict_request_type WHERE code = OLD.request_type)) THEN
    RAISE EXCEPTION 'user % may not decide %', NEW.decided_by, OLD.request_type;
  END IF;
  NEW.decided_at := CASE WHEN NEW.status = 'EXPIRED' THEN NULL ELSE now() END;
  NEW.decided_txid := CASE WHEN NEW.status = 'APPROVED' THEN txid_current() END;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.guard_session() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'session % has already ended', OLD.session_id;
  END IF;
  IF NEW.session_id <> OLD.session_id OR NEW.token_hash <> OLD.token_hash OR NEW.user_id <> OLD.user_id
     OR NEW.created_at <> OLD.created_at OR NEW.absolute_expires_at <> OLD.absolute_expires_at THEN
    RAISE EXCEPTION 'session identity fields cannot change';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.has_permission(p_user uuid, p_permission text) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM iam.user_account u
    JOIN iam.user_role ur USING (user_id)
    JOIN iam.role_permission rp ON rp.role_id = ur.role_id
    WHERE u.user_id = p_user AND u.user_type = 'HUMAN' AND u.status = 'ACTIVE'
      AND rp.permission_code = p_permission)
$$;

CREATE FUNCTION iam.protect_admin_permissions() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM iam.role WHERE role_id = OLD.role_id AND role_code = 'ADMIN') THEN
    RAISE EXCEPTION 'permissions cannot be removed from the built-in ADMIN role';
  END IF;
  RETURN OLD;
END $$;

CREATE FUNCTION iam.protect_builtin_role() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.is_builtin AND (TG_OP = 'DELETE' OR NEW.role_code <> OLD.role_code OR NOT NEW.is_builtin) THEN
    RAISE EXCEPTION 'built-in role % cannot be deleted or renamed', OLD.role_code;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE FUNCTION iam.protect_policy_row() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'iam.security_policy row cannot be deleted';
END $$;

CREATE FUNCTION iam.protect_system_user() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.user_type = 'SYSTEM' THEN
    RAISE EXCEPTION 'the SYSTEM user cannot be changed';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

CREATE TABLE iam.approval_request (
    request_id uuid NOT NULL,
    request_type text NOT NULL,
    status text NOT NULL,
    customer_id uuid,
    entry_id uuid,
    txn_id uuid,
    target_user_id uuid,
    role_id uuid,
    before_data jsonb,
    proposed_data jsonb NOT NULL,
    reason text NOT NULL,
    requested_by uuid NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    decided_by uuid,
    decided_at timestamp with time zone,
    decided_txid bigint,
    decision_note text,
    CONSTRAINT approval_request_reason_check CHECK ((btrim(reason) <> ''::text)),
    CONSTRAINT ck_request_cancel_self CHECK (((status <> 'CANCELLED'::text) OR (decided_by = requested_by))),
    CONSTRAINT ck_request_decision CHECK ((((status = ANY (ARRAY['PENDING'::text, 'EXPIRED'::text])) AND (decided_by IS NULL) AND (decided_at IS NULL)) OR ((status = ANY (ARRAY['APPROVED'::text, 'REJECTED'::text, 'CANCELLED'::text])) AND (decided_by IS NOT NULL) AND (decided_at IS NOT NULL)))),
    CONSTRAINT ck_request_expiry CHECK ((expires_at > requested_at)),
    CONSTRAINT ck_request_four_eyes CHECK (((status <> ALL (ARRAY['APPROVED'::text, 'REJECTED'::text])) OR (decided_by <> requested_by))),
    CONSTRAINT ck_request_proposed CHECK (((jsonb_typeof(proposed_data) = 'object'::text) AND (proposed_data <> '{}'::jsonb))),
    CONSTRAINT ck_request_target CHECK (
CASE request_type
    WHEN 'CUSTOMER_CREATE'::text THEN ((customer_id IS NULL) AND (entry_id IS NULL) AND (txn_id IS NULL) AND (before_data IS NULL) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'CUSTOMER_UPDATE'::text THEN ((customer_id IS NOT NULL) AND (entry_id IS NULL) AND (txn_id IS NULL) AND (before_data IS NOT NULL) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'WHITELIST_CREATE'::text THEN ((customer_id IS NOT NULL) AND (entry_id IS NULL) AND (txn_id IS NULL) AND (before_data IS NULL) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'WHITELIST_UPDATE'::text THEN ((customer_id IS NOT NULL) AND (entry_id IS NOT NULL) AND (txn_id IS NULL) AND (before_data IS NOT NULL) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'DEPOSIT_ASSIGN_CUSTOMER'::text THEN ((customer_id IS NULL) AND (entry_id IS NULL) AND (txn_id IS NOT NULL) AND (proposed_data ? 'customer_id'::text) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'MANUAL_CONFIRM'::text THEN ((customer_id IS NULL) AND (entry_id IS NULL) AND (txn_id IS NOT NULL) AND (proposed_data ? 'rooroo_deposit_id'::text) AND (target_user_id IS NULL) AND (role_id IS NULL))
    WHEN 'USER_CREATE'::text THEN ((num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5) AND (proposed_data ?& ARRAY['user_id'::text, 'username'::text]))
    WHEN 'USER_REACTIVATE'::text THEN ((num_nulls(customer_id, entry_id, txn_id, role_id) = 4) AND (target_user_id IS NOT NULL))
    WHEN 'ROLE_GRANT'::text THEN ((num_nulls(customer_id, entry_id, txn_id) = 3) AND (target_user_id IS NOT NULL) AND (role_id IS NOT NULL))
    WHEN 'CREDENTIAL_RESET'::text THEN ((num_nulls(customer_id, entry_id, txn_id, role_id) = 4) AND (target_user_id IS NOT NULL))
    WHEN 'MANUAL_ENTRY'::text THEN ((num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5) AND (before_data IS NULL) AND (proposed_data ?& ARRAY['kind'::text, 'event_id'::text, 'payload'::text]))
    WHEN 'WITHDRAWAL_ENTRY'::text THEN ((num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5) AND (before_data IS NULL) AND (proposed_data ?& ARRAY['event_id'::text, 'payload'::text]))
    WHEN 'RISK_OVERRIDE'::text THEN ((num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5) AND (before_data IS NULL) AND (proposed_data ?& ARRAY['review_id'::text, 'payload_hash'::text, 'subject'::text]))
    ELSE false
END),
    CONSTRAINT ck_request_txid CHECK (((status = 'APPROVED'::text) = (decided_txid IS NOT NULL)))
);

CREATE FUNCTION iam.require_approved(p_type text, p_new jsonb, p_old jsonb, p_customer uuid, p_entry uuid, p_txn uuid) RETURNS iam.approval_request
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE r iam.approval_request;
BEGIN
  IF NOT iam.approval_required(p_type) THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT * FROM iam.approval_request a
           WHERE a.status = 'APPROVED' AND a.decided_txid = txid_current() AND a.request_type = p_type
             AND a.customer_id IS NOT DISTINCT FROM p_customer
             AND a.entry_id IS NOT DISTINCT FROM p_entry
             AND a.txn_id IS NOT DISTINCT FROM p_txn LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_each(r.proposed_data) p WHERE p_new -> p.key IS DISTINCT FROM p.value)
       AND (r.before_data IS NULL OR p_old IS NULL OR NOT EXISTS (
             SELECT 1 FROM jsonb_each(r.before_data) b WHERE p_old -> b.key IS DISTINCT FROM b.value)) THEN
      RETURN r;
    END IF;
  END LOOP;
  RAISE EXCEPTION '% needs a matching request approved in this transaction', p_type;
END $$;

CREATE FUNCTION iam.require_credential_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE t text;
BEGIN
  IF iam.bootstrap_open() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.password_hash = OLD.password_hash AND NEW.pepper_version = OLD.pepper_version
     AND NEW.totp_secret_enc IS NOT DISTINCT FROM OLD.totp_secret_enc THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT NEW.must_change_password AND EXISTS (
       SELECT 1 FROM audit.event_log e
       WHERE e.txid = txid_current() AND e.actor_user_id = NEW.user_id
         AND e.event_type IN ('PASSWORD_CHANGED', 'TOTP_ENROLLED') AND e.outcome = 'SUCCESS') THEN
    RETURN NEW;
  END IF;
  t := iam.credential_request_type(NEW.user_id);
  IF iam.approval_required(t) AND NOT iam.approved_for_user(ARRAY[t], NEW.user_id) THEN
    RAISE EXCEPTION 'credential change for % needs % approved in this transaction', NEW.user_id, t;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.require_policy_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM audit.event_log e
                 WHERE e.txid = txid_current() AND e.event_type = 'MAKER_CHECKER_SETTING_CHANGED'
                   AND e.actor_user_id = NEW.updated_by AND e.object_table = 'iam.approval_policy'
                   AND e.object_id = NEW.request_type) THEN
    RAISE EXCEPTION 'approval setting % changed without its audit event', NEW.request_type;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION iam.require_role_grant_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF iam.bootstrap_open() OR NOT iam.approval_required('ROLE_GRANT') THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM iam.approval_request a
       WHERE a.status = 'APPROVED' AND a.decided_txid = txid_current() AND a.request_type = 'ROLE_GRANT'
         AND a.target_user_id = NEW.user_id AND a.role_id = NEW.role_id) THEN
    RAISE EXCEPTION 'ROLE_GRANT needs a matching request approved in this transaction';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.require_sso_link_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE t text;
BEGIN
  IF iam.bootstrap_open() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.provider_code, NEW.subject, NEW.user_id) = (OLD.provider_code, OLD.subject, OLD.user_id) THEN
    RETURN NEW;   -- e.g. last_login_at
  END IF;
  t := iam.credential_request_type(NEW.user_id);
  IF iam.approval_required(t) AND NOT iam.approved_for_user(ARRAY[t], NEW.user_id) THEN
    RAISE EXCEPTION 'SSO link for % needs % approved in this transaction', NEW.user_id, t;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.require_user_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.user_type <> 'HUMAN' OR iam.bootstrap_open() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM iam.require_approved('USER_CREATE', to_jsonb(NEW), NULL, NULL, NULL, NULL);
  ELSIF OLD.status = 'DISABLED' AND NEW.status = 'ACTIVE' AND iam.approval_required('USER_REACTIVATE')
        AND NOT iam.approved_for_user(ARRAY['USER_REACTIVATE'], NEW.user_id) THEN
    RAISE EXCEPTION 'USER_REACTIVATE needs a matching request approved in this transaction';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION iam.risk_override_approved(p_request_id uuid, p_review_id uuid, p_payload_hash text) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM iam.approval_request a
     WHERE a.request_id = p_request_id
       AND a.request_type = 'RISK_OVERRIDE'
       AND a.status = 'APPROVED'
       AND a.decided_txid = txid_current()
       AND a.proposed_data ->> 'review_id' = p_review_id::text
       AND a.proposed_data ->> 'payload_hash' = p_payload_hash)
$$;

CREATE TABLE iam.approval_policy (
    request_type text NOT NULL,
    mode text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL
);

CREATE TABLE iam.dict_approval_mode (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_auth_method (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_permission_group (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_request_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    is_final boolean NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_request_type (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    maker_permission text NOT NULL,
    approve_permission text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_secret_kind (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_session_end_reason (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_user_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.dict_user_type (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE iam.ip_allowlist (
    allow_id uuid NOT NULL,
    cidr cidr NOT NULL,
    label text NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT ip_allowlist_cidr_check CHECK ((masklen((cidr)::inet) >=
CASE family((cidr)::inet)
    WHEN 4 THEN 16
    ELSE 32
END)),
    CONSTRAINT ip_allowlist_label_check CHECK ((btrim(label) <> ''::text))
);

CREATE TABLE iam.local_credential (
    user_id uuid NOT NULL,
    user_type text DEFAULT 'HUMAN'::text NOT NULL,
    password_hash text NOT NULL,
    pepper_version smallint NOT NULL,
    password_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    must_change_password boolean NOT NULL,
    totp_secret_enc bytea,
    totp_key_version smallint,
    totp_enrolled_at timestamp with time zone,
    totp_last_step bigint,
    failed_attempts smallint DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_local_totp CHECK ((((totp_secret_enc IS NULL) = (totp_enrolled_at IS NULL)) AND ((totp_secret_enc IS NULL) = (totp_key_version IS NULL)))),
    CONSTRAINT ck_local_totp_step CHECK (((totp_last_step IS NULL) OR (totp_secret_enc IS NOT NULL))),
    CONSTRAINT local_credential_failed_attempts_check CHECK ((failed_attempts >= 0)),
    CONSTRAINT local_credential_password_hash_check CHECK ((password_hash ~~ '$argon2id$%'::text)),
    CONSTRAINT local_credential_pepper_version_check CHECK ((pepper_version >= 1)),
    CONSTRAINT local_credential_user_type_check CHECK ((user_type = 'HUMAN'::text))
);

CREATE TABLE iam.permission (
    permission_code text NOT NULL,
    perm_group text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL,
    CONSTRAINT permission_permission_code_check CHECK ((permission_code ~ '^[A-Z][A-Z0-9_]{2,63}$'::text))
);

CREATE TABLE iam.role (
    role_id uuid NOT NULL,
    role_code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    is_builtin boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT role_name_check CHECK ((btrim(name) <> ''::text)),
    CONSTRAINT role_role_code_check CHECK ((role_code ~ '^[A-Z][A-Z0-9_]{1,31}$'::text))
);

CREATE TABLE iam.role_permission (
    role_id uuid NOT NULL,
    permission_code text NOT NULL,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    granted_by uuid NOT NULL
);

CREATE TABLE iam.secret_registry (
    secret_code text NOT NULL,
    kind text NOT NULL,
    channel_code text,
    description text NOT NULL,
    secret_ref text NOT NULL,
    current_version text NOT NULL,
    previous_valid_until timestamp with time zone,
    rotate_every_days smallint NOT NULL,
    last_rotated_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone,
    owner_user_id uuid NOT NULL,
    enabled boolean NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT secret_registry_current_version_check CHECK ((btrim(current_version) <> ''::text)),
    CONSTRAINT secret_registry_rotate_every_days_check CHECK (((rotate_every_days >= 30) AND (rotate_every_days <= 730))),
    CONSTRAINT secret_registry_secret_code_check CHECK ((secret_code ~ '^[A-Z0-9_]{3,64}$'::text)),
    CONSTRAINT secret_registry_secret_ref_check CHECK ((secret_ref ~ '^sm://[A-Za-z0-9/_.-]+$'::text))
);

CREATE TABLE iam.security_policy (
    policy_id smallint DEFAULT 1 NOT NULL,
    idle_timeout_min smallint NOT NULL,
    absolute_timeout_min smallint NOT NULL,
    single_session boolean NOT NULL,
    ip_allowlist_enabled boolean NOT NULL,
    max_failed_logins smallint NOT NULL,
    lockout_min smallint NOT NULL,
    password_min_length smallint NOT NULL,
    approval_expiry_hours smallint,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    closed_customer_retention_days smallint DEFAULT 30 NOT NULL,
    CONSTRAINT ck_policy_closed_retention CHECK (((closed_customer_retention_days >= 1) AND (closed_customer_retention_days <= 3650))),
    CONSTRAINT ck_policy_timeouts CHECK ((idle_timeout_min < absolute_timeout_min)),
    CONSTRAINT security_policy_absolute_timeout_min_check CHECK (((absolute_timeout_min >= 60) AND (absolute_timeout_min <= 1440))),
    CONSTRAINT security_policy_approval_expiry_hours_check CHECK (((approval_expiry_hours >= 1) AND (approval_expiry_hours <= 168))),
    CONSTRAINT security_policy_idle_timeout_min_check CHECK (((idle_timeout_min >= 5) AND (idle_timeout_min <= 120))),
    CONSTRAINT security_policy_lockout_min_check CHECK (((lockout_min >= 5) AND (lockout_min <= 1440))),
    CONSTRAINT security_policy_max_failed_logins_check CHECK (((max_failed_logins >= 3) AND (max_failed_logins <= 10))),
    CONSTRAINT security_policy_password_min_length_check CHECK (((password_min_length >= 10) AND (password_min_length <= 20))),
    CONSTRAINT security_policy_policy_id_check CHECK ((policy_id = 1))
);

CREATE TABLE iam.session (
    session_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    user_id uuid NOT NULL,
    user_type text DEFAULT 'HUMAN'::text NOT NULL,
    auth_method text NOT NULL,
    sso_provider text,
    client_ip inet NOT NULL,
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    absolute_expires_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    end_reason text,
    ended_by uuid,
    CONSTRAINT ck_session_end CHECK (((ended_at IS NULL) = (end_reason IS NULL))),
    CONSTRAINT ck_session_expiry CHECK ((absolute_expires_at > created_at)),
    CONSTRAINT ck_session_revoked CHECK (((NOT (end_reason IS DISTINCT FROM 'REVOKED'::text)) = (ended_by IS NOT NULL))),
    CONSTRAINT ck_session_sso CHECK (((auth_method = 'SSO'::text) = (sso_provider IS NOT NULL))),
    CONSTRAINT session_token_hash_check CHECK ((octet_length(token_hash) = 32)),
    CONSTRAINT session_user_type_check CHECK ((user_type = 'HUMAN'::text))
);

CREATE TABLE iam.sso_identity (
    provider_code text NOT NULL,
    subject text NOT NULL,
    user_id uuid NOT NULL,
    user_type text DEFAULT 'HUMAN'::text NOT NULL,
    linked_at timestamp with time zone DEFAULT now() NOT NULL,
    linked_by uuid NOT NULL,
    last_login_at timestamp with time zone,
    CONSTRAINT sso_identity_subject_check CHECK ((btrim(subject) <> ''::text)),
    CONSTRAINT sso_identity_user_type_check CHECK ((user_type = 'HUMAN'::text))
);

CREATE TABLE iam.sso_provider (
    provider_code text NOT NULL,
    display_name text NOT NULL,
    issuer_url text NOT NULL,
    client_id text NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT sso_provider_issuer_url_check CHECK ((issuer_url ~ '^https://'::text)),
    CONSTRAINT sso_provider_provider_code_check CHECK ((provider_code ~ '^[A-Z0-9_]{2,32}$'::text))
);

CREATE TABLE iam.user_account (
    user_id uuid NOT NULL,
    user_type text NOT NULL,
    username text NOT NULL,
    display_name text NOT NULL,
    email text,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT ck_user_human_email CHECK (((user_type <> 'HUMAN'::text) OR (email IS NOT NULL))),
    CONSTRAINT user_account_display_name_check CHECK ((btrim(display_name) <> ''::text)),
    CONSTRAINT user_account_email_check CHECK (((email = lower(btrim(email))) AND (email ~~ '%_@_%'::text))),
    CONSTRAINT user_account_username_check CHECK (((username = lower(username)) AND (char_length(username) <= 254) AND ((username ~ '^[a-z0-9._-]{3,64}$'::text) OR (username ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'::text))))
);

CREATE TABLE iam.user_role (
    user_id uuid NOT NULL,
    user_type text DEFAULT 'HUMAN'::text NOT NULL,
    role_id uuid NOT NULL,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    granted_by uuid NOT NULL,
    CONSTRAINT user_role_user_type_check CHECK ((user_type = 'HUMAN'::text))
);


-- ======================================================================================
-- schema customer：函数与表
-- ======================================================================================

CREATE FUNCTION customer.check_account_parts(p_institution text, p_account text, p_required boolean, OUT institution_code text, OUT account_number text) RETURNS record
    LANGUAGE plpgsql IMMUTABLE
    AS $$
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

CREATE FUNCTION customer.check_change_log_request() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE t text;
BEGIN
  IF NEW.operation <> 'DISABLE' THEN
    -- ENABLE (re-enable) is a *_UPDATE request, as in iam.dict_request_type
    t := CASE WHEN NEW.entry_id IS NULL THEN 'CUSTOMER_' ELSE 'WHITELIST_' END
         || CASE NEW.operation WHEN 'CREATE' THEN 'CREATE' ELSE 'UPDATE' END;
    IF iam.approval_required(t) AND NEW.approval_request_id IS NULL THEN
      RAISE EXCEPTION '% needs an approved request (approval setting is DUAL_APPROVAL)', t;
    ELSIF NOT iam.approval_required(t) AND NEW.approval_request_id IS NOT NULL THEN
      RAISE EXCEPTION '% is LOG_ONLY; change_log must not cite a request', t;
    END IF;
  END IF;
  IF NEW.approval_request_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM iam.approval_request r
       WHERE r.request_id = NEW.approval_request_id AND r.status = 'APPROVED'
         AND r.decided_txid = txid_current()
         AND (r.customer_id IS NULL OR r.customer_id = NEW.customer_id)) THEN
    RAISE EXCEPTION 'change_log cites request % that was not approved in this transaction', NEW.approval_request_id;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION customer.guard_deleted_customer() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.status = 'DELETED' THEN
    RAISE EXCEPTION 'customer % is deleted and cannot change', OLD.customer_id;
  END IF;
  IF NEW.status = 'DELETED' AND OLD.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'only a closed customer can be deleted (customer % is %)', OLD.customer_id, OLD.status;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION customer.is_account_number(v text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$ SELECT v ~ '^[A-Z0-9]{4,34}$' $_$;

CREATE FUNCTION customer.is_institution_code(v text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $_$ SELECT v ~ '^[A-Z0-9]{3,11}$' $_$;

CREATE FUNCTION customer.ledger_frozen_once_used() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION customer.normalise_account_part(v text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT NULLIF(upper(regexp_replace(v, '[^A-Za-z0-9]', '', 'g')), '')
$$;

CREATE FUNCTION customer.normalise_crypto_address(p_address text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $_$
  -- EVM addresses are compared lower case: the mixed case providers send is a checksum
  -- (EIP-55), not part of the address. Addresses on other chains are case-sensitive and are
  -- only trimmed.
  SELECT CASE
           WHEN p_address IS NULL THEN NULL
           WHEN btrim(p_address) ~ '^0x[0-9A-Fa-f]{40}$' THEN lower(btrim(p_address))
           ELSE btrim(p_address)
         END
$_$;

CREATE FUNCTION customer.normalise_network(p_network text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  -- Upper case so it compares equal to the whitelist, and because
  -- `deposit_transaction_network_check` and `whitelist_entry_network_check` both require it.
  SELECT CASE WHEN p_network IS NULL THEN NULL ELSE upper(btrim(p_network)) END
$$;

CREATE FUNCTION customer.require_change_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  n jsonb := to_jsonb(NEW);
  o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  skip text[] := ARRAY['status', 'updated_at', 'updated_by'];
  t text;
  req iam.approval_request;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status <> 'ACTIVE' AND (n - skip) = (o - skip) THEN
    RETURN NULL;   -- immediate disable
  END IF;
  t := CASE TG_TABLE_NAME WHEN 'customer' THEN 'CUSTOMER_' ELSE 'WHITELIST_' END
       || CASE TG_OP WHEN 'INSERT' THEN 'CREATE' ELSE 'UPDATE' END;
  IF NOT iam.approval_required(t) THEN
    RETURN NULL;   -- LOG_ONLY: change_log + audit event are still required by their own triggers
  END IF;
  IF TG_TABLE_NAME = 'customer' THEN
    req := iam.require_approved(t, n, o, CASE TG_OP WHEN 'INSERT' THEN NULL ELSE NEW.customer_id END, NULL, NULL);
  ELSE
    req := iam.require_approved(t, n, o, (n ->> 'customer_id')::uuid,
                                CASE TG_OP WHEN 'INSERT' THEN NULL ELSE (n ->> 'entry_id')::uuid END, NULL);
  END IF;
  IF (n ->> 'updated_by')::uuid <> req.requested_by THEN
    RAISE EXCEPTION 'updated_by must be the maker of request %', req.request_id;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION customer.require_change_log() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM customer.change_log c
       WHERE c.changed_at = now() AND c.customer_id = NEW.customer_id
         AND c.entry_id IS NOT DISTINCT FROM CASE TG_TABLE_NAME WHEN 'whitelist_entry' THEN (to_jsonb(NEW) ->> 'entry_id')::uuid END) THEN
    RAISE EXCEPTION 'change to %.% has no change_log row in this transaction', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION customer.require_open_customer_for_entry() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND EXISTS (
       SELECT 1 FROM customer.customer c
       WHERE c.customer_id = NEW.customer_id AND c.status IN ('CLOSED', 'DELETED')) THEN
    RAISE EXCEPTION 'customer % is closed, so whitelist entry % cannot be active', NEW.customer_id, NEW.entry_id;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION customer.require_shared_account_reason() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION customer.whitelist_normalise() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION customer.whitelist_type_frozen() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.entry_type <> OLD.entry_type THEN
    RAISE EXCEPTION 'Entry type cannot change. Disable this entry and add a new one.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE customer.change_log (
    change_id bigint NOT NULL,
    customer_id uuid NOT NULL,
    entry_id uuid,
    operation text NOT NULL,
    operator_id uuid NOT NULL,
    approval_request_id uuid,
    approved_by uuid,
    before_data jsonb,
    after_data jsonb NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_change_log_approval CHECK ((((approval_request_id IS NULL) AND (approved_by IS NULL)) OR ((operation <> 'DISABLE'::text) AND (approval_request_id IS NOT NULL) AND (approved_by IS NOT NULL) AND (approved_by <> operator_id)))),
    CONSTRAINT ck_change_log_create CHECK (((operation = 'CREATE'::text) = (before_data IS NULL)))
);

ALTER TABLE customer.change_log ALTER COLUMN change_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME customer.change_log_change_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE customer.customer (
    customer_id uuid NOT NULL,
    customer_name text NOT NULL,
    status text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    ledger_provider text,
    ledger_cpty_org text,
    ledger_cpty_account text,
    CONSTRAINT ck_customer_ledger_complete CHECK ((num_nulls(ledger_provider, ledger_cpty_org, ledger_cpty_account) = ANY (ARRAY[0, 3]))),
    CONSTRAINT ck_customer_ledger_parts CHECK ((((ledger_provider IS NULL) OR (ledger_provider ~ '^[A-Za-z0-9_.-]{1,64}$'::text)) AND ((ledger_cpty_org IS NULL) OR (ledger_cpty_org ~ '^[A-Za-z0-9_.-]{1,64}$'::text)) AND ((ledger_cpty_account IS NULL) OR (ledger_cpty_account ~ '^[A-Za-z0-9_.-]{1,64}$'::text))))
);

CREATE TABLE customer.dict_customer_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE customer.dict_entry_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE customer.dict_entry_type (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE customer.dict_operation_type (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE customer.whitelist_entry (
    entry_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    entry_type text NOT NULL,
    label text NOT NULL,
    currency text NOT NULL,
    account_name text,
    address text,
    network text,
    memo_tag text,
    reference text,
    note text,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    institution_code text,
    account_number text,
    shared_account_reason text,
    CONSTRAINT ck_whitelist_account_format CHECK ((((institution_code IS NULL) OR customer.is_institution_code(institution_code)) AND ((account_number IS NULL) OR customer.is_account_number(account_number)))),
    CONSTRAINT ck_whitelist_address_chars CHECK ((address !~ '[[:space:]]'::text)),
    CONSTRAINT ck_whitelist_crypto CHECK (((entry_type <> 'CRYPTO_ADDRESS'::text) OR ((address IS NOT NULL) AND (network IS NOT NULL) AND (institution_code IS NULL) AND (account_number IS NULL) AND (account_name IS NULL)))),
    CONSTRAINT ck_whitelist_fiat CHECK (((entry_type <> 'FIAT_ACCOUNT'::text) OR ((institution_code IS NOT NULL) AND (account_number IS NOT NULL) AND (address IS NULL) AND (network IS NULL) AND (memo_tag IS NULL)))),
    CONSTRAINT ck_whitelist_shared_reason CHECK (((shared_account_reason IS NULL) OR (btrim(shared_account_reason) <> ''::text))),
    CONSTRAINT whitelist_entry_address_check CHECK ((address = btrim(address))),
    CONSTRAINT whitelist_entry_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT whitelist_entry_network_check CHECK ((network = upper(network)))
);


-- ======================================================================================
-- schema raw：函数与表
-- ======================================================================================

CREATE FUNCTION raw.check_converted_matches_deposit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION raw.check_manual_entry() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT iam.has_permission(NEW.entered_by, 'DEPOSIT_MANUAL_ENTRY') THEN
    RAISE EXCEPTION 'user % may not enter manual deposits', NEW.entered_by USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION raw.check_parse_failed_listed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM raw.raw_message m WHERE m.raw_message_id = NEW.raw_message_id AND m.adaptor_result = 'PARSE_FAILED')
     AND NOT EXISTS (SELECT 1 FROM raw.adaptor_error e WHERE e.raw_message_id = NEW.raw_message_id) THEN
    RAISE EXCEPTION 'raw message % is PARSE_FAILED but has no adaptor_error row', NEW.raw_message_id;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION raw.raw_message_frozen() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'raw message % cannot change after it is stored', OLD.raw_message_id USING ERRCODE = 'check_violation';
END $$;

CREATE FUNCTION raw.require_manual_entry_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF iam.approval_required('MANUAL_ENTRY') AND NOT EXISTS (
       SELECT 1 FROM iam.approval_request a
       WHERE a.status = 'APPROVED' AND a.decided_txid = txid_current() AND a.request_type = 'MANUAL_ENTRY'
         AND a.requested_by = NEW.entered_by AND a.proposed_data ->> 'event_id' = NEW.event_id) THEN
    RAISE EXCEPTION 'MANUAL_ENTRY needs a matching request approved in this transaction';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION raw.require_manual_entry_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM audit.event_log e
                 WHERE e.txid = txid_current() AND e.event_type = 'DEPOSIT_MANUAL_ENTERED'
                   AND e.actor_user_id = NEW.entered_by AND e.object_table = 'raw.raw_message'
                   AND e.object_id = NEW.raw_message_id::text) THEN
    RAISE EXCEPTION 'manual entry % has no DEPOSIT_MANUAL_ENTERED audit event in this transaction', NEW.raw_message_id;
  END IF;
  RETURN NULL;
END $$;

CREATE TABLE raw.adaptor_error (
    error_id bigint NOT NULL,
    raw_message_id bigint NOT NULL,
    adaptor_version text NOT NULL,
    error_message text NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    resolution text DEFAULT 'OPEN'::text NOT NULL,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    resolution_note text,
    CONSTRAINT ck_adaptor_error_resolved CHECK ((((resolution = 'OPEN'::text) AND (resolved_by IS NULL) AND (resolved_at IS NULL)) OR ((resolution <> 'OPEN'::text) AND (resolved_by IS NOT NULL) AND (resolved_at IS NOT NULL))))
);

ALTER TABLE raw.adaptor_error ALTER COLUMN error_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME raw.adaptor_error_error_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE raw.dict_adaptor_result (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE raw.dict_error_resolution (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE raw.raw_message (
    raw_message_id bigint NOT NULL,
    channel_code text NOT NULL,
    source_address text NOT NULL,
    event_id text NOT NULL,
    payload_text text NOT NULL,
    payload jsonb NOT NULL,
    adaptor_result text DEFAULT 'RECEIVED'::text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    entered_by uuid,
    CONSTRAINT ck_raw_entered_by CHECK (((channel_code = 'MANUAL'::text) = (entered_by IS NOT NULL))),
    CONSTRAINT ck_raw_entered_by_human CHECK (((entered_by IS NULL) OR (entered_by <> '00000000-0000-7000-8000-000000000001'::uuid))),
    CONSTRAINT ck_raw_message_processed CHECK (((adaptor_result = 'RECEIVED'::text) = (processed_at IS NULL)))
);

ALTER TABLE raw.raw_message ALTER COLUMN raw_message_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME raw.raw_message_raw_message_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


-- ======================================================================================
-- schema stp：函数与表
-- ======================================================================================

CREATE FUNCTION stp.check_attempt_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE req iam.approval_request;
BEGIN
  IF iam.approval_required('DEPOSIT_ASSIGN_CUSTOMER') THEN
    req := iam.require_approved('DEPOSIT_ASSIGN_CUSTOMER', to_jsonb(NEW), NULL, NULL, NULL, NEW.txn_id);
    IF NEW.approval_request_id IS DISTINCT FROM req.request_id THEN
      RAISE EXCEPTION 'manual customer assignment must cite request %', req.request_id;
    END IF;
  ELSIF NEW.approval_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'DEPOSIT_ASSIGN_CUSTOMER is LOG_ONLY; the attempt must not cite a request';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION stp.check_done_has_match() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stp.deposit_transaction d WHERE d.txn_id = NEW.txn_id AND d.status = 'DONE')
     AND NOT EXISTS (
       SELECT 1 FROM stp.deposit_match m
       JOIN stp.rooroo_record r USING (rooroo_record_id)
       JOIN stp.deposit_transaction d ON d.txn_id = m.txn_id
       JOIN customer.customer c ON c.customer_id = d.customer_id
       WHERE m.txn_id = NEW.txn_id AND m.match_status = 'MATCHED'
         AND r.ledger_provider = c.ledger_provider AND r.ledger_cpty_org = c.ledger_cpty_org
         AND r.ledger_cpty_account = c.ledger_cpty_account
         AND r.currency = d.currency AND r.amount = d.amount) THEN
    RAISE EXCEPTION 'deposit % cannot be DONE without an agreeing MATCHED RooRoo record', NEW.txn_id;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION stp.check_manual_crypto_hash() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.network || '|' || lower(NEW.tx_hash), 0));
  IF EXISTS (SELECT 1 FROM stp.deposit_transaction d
             WHERE d.rail = 'CRYPTO' AND d.network = NEW.network AND lower(d.tx_hash) = lower(NEW.tx_hash)) THEN
    RAISE EXCEPTION 'a deposit with % hash % already exists', NEW.network, NEW.tx_hash USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION stp.check_match() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION stp.check_match_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE r stp.rooroo_record; req iam.approval_request;
BEGIN
  SELECT * INTO r FROM stp.rooroo_record WHERE rooroo_record_id = NEW.rooroo_record_id;
  IF r.source = 'MANUAL_QUERY' AND NEW.match_method <> 'MANUAL' THEN
    RAISE EXCEPTION 'a manually queried RooRoo record can only be matched as MANUAL';
  END IF;
  IF NEW.match_method = 'MANUAL' THEN
    IF iam.approval_required('MANUAL_CONFIRM') THEN
      req := iam.require_approved('MANUAL_CONFIRM', jsonb_build_object('rooroo_deposit_id', r.rooroo_deposit_id),
                                  NULL, NULL, NULL, NEW.txn_id);
      IF NEW.approval_request_id IS DISTINCT FROM req.request_id THEN
        RAISE EXCEPTION 'manual match must cite request %', req.request_id;
      END IF;
    ELSIF NEW.approval_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'MANUAL_CONFIRM is LOG_ONLY; the match must not cite a request';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION stp.check_txn_customer_copy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE a stp.customer_match_attempt;
BEGIN
  SELECT * INTO a FROM stp.customer_match_attempt WHERE txn_id = NEW.txn_id ORDER BY attempt_id DESC LIMIT 1;
  IF NEW.customer_id IS NOT NULL AND (a.attempt_id IS NULL OR a.result <> 'MATCHED'
       OR a.customer_id <> NEW.customer_id
       OR a.whitelist_entry_id IS DISTINCT FROM NEW.whitelist_entry_id) THEN
    RAISE EXCEPTION 'deposit % customer must equal its latest MATCHED customer_match_attempt', NEW.txn_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION stp.deposit_normalise_sender() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  SELECT p.institution_code, p.account_number
    INTO NEW.sender_institution_code, NEW.sender_account_number
  FROM customer.check_account_parts(NEW.sender_institution_code, NEW.sender_account_number, false) p;

  NEW.network        := customer.normalise_network(NEW.network);
  NEW.sender_address := customer.normalise_crypto_address(NEW.sender_address);
  NEW.memo_tag       := NULLIF(btrim(NEW.memo_tag), '');
  RETURN NEW;
END $$;

CREATE FUNCTION stp.deposit_sender_frozen() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.sender_institution_code IS DISTINCT FROM OLD.sender_institution_code
     OR NEW.sender_account_number IS DISTINCT FROM OLD.sender_account_number THEN
    RAISE EXCEPTION 'Sender details of a deposit cannot change after it is stored'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION stp.forbid_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME;
END $$;

CREATE FUNCTION stp.guard_final() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.status IN ('DONE', 'FAILED')
     AND (NEW.status IS DISTINCT FROM OLD.status
          OR NEW.amount <> OLD.amount
          OR NEW.currency <> OLD.currency
          OR NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
    RAISE EXCEPTION 'transaction % is final (%)', OLD.txn_id, OLD.status;
  END IF;
  NEW.updated_at := now();
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END $$;

CREATE FUNCTION stp.require_assign_approval() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM iam.require_approved('DEPOSIT_ASSIGN_CUSTOMER', to_jsonb(NEW), NULL, NULL, NULL, NEW.txn_id);
  RETURN NEW;
END $$;

CREATE FUNCTION stp.touch_row() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE FUNCTION stp.withdrawal_check_insert() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION stp.withdrawal_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION stp.zai_credential_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.credential_id IS DISTINCT FROM OLD.credential_id
     OR NEW.name IS DISTINCT FROM OLD.name
     OR NEW.environment IS DISTINCT FROM OLD.environment
     OR NEW.token_url IS DISTINCT FROM OLD.token_url
     OR NEW.core_api_url IS DISTINCT FROM OLD.core_api_url
     OR NEW.platform_api_url IS DISTINCT FROM OLD.platform_api_url
     OR NEW.client_id_enc IS DISTINCT FROM OLD.client_id_enc
     OR NEW.client_secret_enc IS DISTINCT FROM OLD.client_secret_enc
     OR NEW.scope_enc IS DISTINCT FROM OLD.scope_enc
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Zai credential % cannot be changed: add a new one', OLD.credential_id
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE FUNCTION stp.zai_customer_link_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.link_id IS DISTINCT FROM OLD.link_id
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.environment IS DISTINCT FROM OLD.environment
     OR NEW.zai_user_id IS DISTINCT FROM OLD.zai_user_id
     OR NEW.origin IS DISTINCT FROM OLD.origin
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'Zai link % cannot be re-pointed: unlink it and link again', OLD.link_id
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE stp.channel (
    channel_code text NOT NULL,
    channel_name text NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT channel_channel_code_check CHECK ((channel_code ~ '^[A-Z0-9_]{2,32}$'::text))
);

CREATE TABLE stp.channel_rail (
    channel_code text NOT NULL,
    rail text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE stp.channel_source (
    channel_code text NOT NULL,
    source_address text NOT NULL,
    status text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT channel_source_source_address_check CHECK (((source_address = btrim(source_address)) AND (source_address <> ''::text)))
);

CREATE TABLE stp.customer_match_attempt (
    attempt_id bigint NOT NULL,
    txn_id uuid NOT NULL,
    result text NOT NULL,
    method text NOT NULL,
    customer_id uuid,
    whitelist_entry_id uuid,
    matched_by uuid NOT NULL,
    approval_request_id uuid,
    approved_by uuid,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_attempt_auto CHECK (((method <> 'AUTO'::text) OR ((matched_by = '00000000-0000-7000-8000-000000000001'::uuid) AND (approval_request_id IS NULL) AND (approved_by IS NULL) AND ((result <> 'MATCHED'::text) OR (whitelist_entry_id IS NOT NULL))))),
    CONSTRAINT ck_attempt_chosen CHECK (((result = 'MATCHED'::text) = (customer_id IS NOT NULL))),
    CONSTRAINT ck_attempt_entry CHECK (((whitelist_entry_id IS NULL) OR (customer_id IS NOT NULL))),
    CONSTRAINT ck_attempt_manual CHECK (((method <> 'MANUAL'::text) OR ((result = 'MATCHED'::text) AND (matched_by <> '00000000-0000-7000-8000-000000000001'::uuid) AND (((approval_request_id IS NULL) AND (approved_by IS NULL)) OR ((approval_request_id IS NOT NULL) AND (approved_by IS NOT NULL) AND (approved_by <> matched_by))))))
);

ALTER TABLE stp.customer_match_attempt ALTER COLUMN attempt_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.customer_match_attempt_attempt_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.customer_match_candidate (
    attempt_id bigint NOT NULL,
    whitelist_entry_id uuid NOT NULL,
    customer_id uuid NOT NULL
);

CREATE TABLE stp.deposit_match (
    match_id bigint NOT NULL,
    txn_id uuid NOT NULL,
    rooroo_record_id bigint NOT NULL,
    match_status text NOT NULL,
    match_method text NOT NULL,
    mismatch_fields text[],
    matched_by uuid NOT NULL,
    approval_request_id uuid,
    approved_by uuid,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_match_auto CHECK (((match_method <> 'AUTO'::text) OR ((matched_by = '00000000-0000-7000-8000-000000000001'::uuid) AND (approval_request_id IS NULL) AND (approved_by IS NULL)))),
    CONSTRAINT ck_match_manual CHECK (((match_method <> 'MANUAL'::text) OR ((matched_by <> '00000000-0000-7000-8000-000000000001'::uuid) AND (((approval_request_id IS NULL) AND (approved_by IS NULL)) OR ((approval_request_id IS NOT NULL) AND (approved_by IS NOT NULL) AND (approved_by <> matched_by)))))),
    CONSTRAINT ck_match_mismatch CHECK (((match_status = 'MISMATCH'::text) = ((mismatch_fields IS NOT NULL) AND (cardinality(mismatch_fields) > 0))))
);

ALTER TABLE stp.deposit_match ALTER COLUMN match_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.deposit_match_match_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.deposit_transaction (
    txn_id uuid NOT NULL,
    raw_message_id bigint NOT NULL,
    channel_code text NOT NULL,
    rail text NOT NULL,
    provider_txn_id text NOT NULL,
    currency text NOT NULL,
    amount numeric(38,18) NOT NULL,
    fee_amount numeric(38,18),
    provider_status text NOT NULL,
    adaptor_version text NOT NULL,
    sender_account_name text,
    sender_address text,
    network text,
    memo_tag text,
    reference text,
    tx_hash text,
    receiving_account text,
    receiving_address text,
    occurred_at timestamp with time zone NOT NULL,
    customer_id uuid,
    whitelist_entry_id uuid,
    status text DEFAULT 'NEW'::text NOT NULL,
    wc_reason text,
    claimed_at timestamp with time zone,
    retry_count smallint DEFAULT 0 NOT NULL,
    next_retry_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    row_version integer DEFAULT 0 NOT NULL,
    sender_institution_code text,
    sender_account_number text,
    CONSTRAINT ck_txn_claimed CHECK (((status = 'PROCESSING'::text) = (claimed_at IS NOT NULL))),
    CONSTRAINT ck_txn_crypto CHECK (((rail <> 'CRYPTO'::text) OR ((network IS NOT NULL) AND (tx_hash IS NOT NULL)))),
    CONSTRAINT ck_txn_crypto_fields CHECK (((rail = 'CRYPTO'::text) OR ((sender_address IS NULL) AND (network IS NULL) AND (memo_tag IS NULL) AND (tx_hash IS NULL)))),
    CONSTRAINT ck_txn_done CHECK (((status <> 'DONE'::text) OR (customer_id IS NOT NULL))),
    CONSTRAINT ck_txn_fiat_fields CHECK (((rail = 'FIAT'::text) OR ((sender_account_name IS NULL) AND (sender_institution_code IS NULL) AND (sender_account_number IS NULL)))),
    CONSTRAINT ck_txn_provider_txn_id CHECK ((provider_txn_id ~ '^\S(.*\S)?$'::text)),
    CONSTRAINT ck_txn_rail_fields CHECK ((((rail = 'FIAT'::text) AND (receiving_address IS NULL)) OR ((rail = 'CRYPTO'::text) AND (receiving_account IS NULL)))),
    CONSTRAINT ck_txn_retry CHECK (((next_retry_at IS NULL) OR (status = 'PROCESSING'::text))),
    CONSTRAINT ck_txn_sender_account_complete CHECK (((sender_institution_code IS NULL) = (sender_account_number IS NULL))),
    CONSTRAINT ck_txn_sender_account_format CHECK ((((sender_institution_code IS NULL) OR customer.is_institution_code(sender_institution_code)) AND ((sender_account_number IS NULL) OR customer.is_account_number(sender_account_number)))),
    CONSTRAINT ck_txn_wc_reason CHECK (((status = 'WAITING_CONFIRM'::text) = (wc_reason IS NOT NULL))),
    CONSTRAINT deposit_transaction_adaptor_version_check CHECK ((btrim(adaptor_version) <> ''::text)),
    CONSTRAINT deposit_transaction_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT deposit_transaction_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT deposit_transaction_fee_amount_check CHECK ((fee_amount >= (0)::numeric)),
    CONSTRAINT deposit_transaction_network_check CHECK ((network = upper(network))),
    CONSTRAINT deposit_transaction_provider_status_check CHECK ((btrim(provider_status) <> ''::text)),
    CONSTRAINT deposit_transaction_receiving_address_check CHECK ((receiving_address = btrim(receiving_address))),
    CONSTRAINT deposit_transaction_retry_count_check CHECK ((retry_count >= 0)),
    CONSTRAINT deposit_transaction_sender_address_check CHECK ((sender_address = btrim(sender_address)))
);

CREATE TABLE stp.dict_call_result (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_call_type (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_channel_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_customer_match_method (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_customer_match_result (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_match_method (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_match_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_rail (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_rooroo_source (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_txn_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    is_final boolean NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_wc_reason (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.dict_withdrawal_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE stp.history_event (
    transaction_id text NOT NULL,
    event_type text NOT NULL,
    external_transaction_id text,
    ticket text,
    notes text,
    integral_user text,
    created_date timestamp with time zone NOT NULL,
    amount numeric(38,18) NOT NULL,
    balance numeric(38,18) NOT NULL,
    currency text NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    source_stp boolean NOT NULL,
    refreshed_at timestamp with time zone NOT NULL,
    CONSTRAINT history_event_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT history_event_event_type_check CHECK ((event_type = ANY (ARRAY['Deposit'::text, 'Withdraw'::text]))),
    CONSTRAINT history_event_transaction_id_check CHECK ((btrim(transaction_id) <> ''::text))
);

CREATE TABLE stp.history_event_backfill (
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    attempted_at timestamp with time zone NOT NULL,
    backfilled_at timestamp with time zone,
    events integer DEFAULT 0 NOT NULL,
    error text,
    CONSTRAINT ck_backfill_outcome CHECK (((backfilled_at IS NULL) = (error IS NOT NULL))),
    CONSTRAINT history_event_backfill_events_check CHECK ((events >= 0))
);

CREATE TABLE stp.history_event_sync_state (
    id smallint DEFAULT 1 NOT NULL,
    last_attempt_at timestamp with time zone NOT NULL,
    last_success_at timestamp with time zone,
    last_trigger text NOT NULL,
    last_from_date date NOT NULL,
    last_ledgers integer NOT NULL,
    last_events integer NOT NULL,
    last_inserted integer NOT NULL,
    last_failures integer NOT NULL,
    last_error text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT history_event_sync_state_id_check CHECK ((id = 1)),
    CONSTRAINT history_event_sync_state_last_events_check CHECK ((last_events >= 0)),
    CONSTRAINT history_event_sync_state_last_failures_check CHECK ((last_failures >= 0)),
    CONSTRAINT history_event_sync_state_last_inserted_check CHECK ((last_inserted >= 0)),
    CONSTRAINT history_event_sync_state_last_ledgers_check CHECK ((last_ledgers >= 0)),
    CONSTRAINT history_event_sync_state_last_trigger_check CHECK ((last_trigger = ANY (ARRAY['PAGE_OPEN'::text, 'UPDATE_BUTTON'::text, 'NIGHTLY'::text])))
);

CREATE TABLE stp.ledger_balance (
    currency text NOT NULL,
    balance numeric(38,18) NOT NULL,
    available numeric(38,18) NOT NULL,
    source_record_id bigint,
    as_of timestamp with time zone NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    source text NOT NULL,
    CONSTRAINT ck_ledger_balance_record CHECK (((source = 'DEPOSIT'::text) = (source_record_id IS NOT NULL))),
    CONSTRAINT ck_ledger_balance_source CHECK ((source = ANY (ARRAY['DEPOSIT'::text, 'WITHDRAWAL'::text, 'REFRESH'::text]))),
    CONSTRAINT ledger_balance_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text)))
);

CREATE TABLE stp.rooroo_call_log (
    call_id bigint NOT NULL,
    txn_id uuid NOT NULL,
    call_type text NOT NULL,
    attempt_no smallint NOT NULL,
    idempotency_key text NOT NULL,
    requested_by uuid NOT NULL,
    request_body jsonb NOT NULL,
    response_body jsonb,
    http_status smallint,
    result text NOT NULL,
    error_message text,
    called_at timestamp with time zone DEFAULT now() NOT NULL,
    duration_ms integer NOT NULL,
    CONSTRAINT ck_call_error CHECK (((result = 'SUCCESS'::text) = (error_message IS NULL))),
    CONSTRAINT rooroo_call_log_attempt_no_check CHECK ((attempt_no >= 1)),
    CONSTRAINT rooroo_call_log_duration_ms_check CHECK ((duration_ms >= 0)),
    CONSTRAINT rooroo_call_log_http_status_check CHECK (((http_status >= 100) AND (http_status <= 599)))
);

ALTER TABLE stp.rooroo_call_log ALTER COLUMN call_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.rooroo_call_log_call_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.rooroo_connection (
    connection_id smallint NOT NULL,
    base_url text NOT NULL,
    login_org text NOT NULL,
    username text NOT NULL,
    password_enc text NOT NULL,
    totp_secret_enc text NOT NULL,
    password_changed_at timestamp with time zone NOT NULL,
    totp_changed_at timestamp with time zone NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT rooroo_connection_base_url_check CHECK ((base_url ~ '^https://\S+[^/\s]$'::text)),
    CONSTRAINT rooroo_connection_connection_id_check CHECK ((connection_id = 1)),
    CONSTRAINT rooroo_connection_login_org_check CHECK (((btrim(login_org) <> ''::text) AND (login_org = btrim(login_org)))),
    CONSTRAINT rooroo_connection_password_enc_check CHECK ((password_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text)),
    CONSTRAINT rooroo_connection_totp_secret_enc_check CHECK ((totp_secret_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text)),
    CONSTRAINT rooroo_connection_username_check CHECK (((btrim(username) <> ''::text) AND (username = btrim(username))))
);

CREATE TABLE stp.rooroo_record (
    rooroo_record_id bigint NOT NULL,
    rooroo_deposit_id text NOT NULL,
    source text NOT NULL,
    call_id bigint NOT NULL,
    currency text NOT NULL,
    amount numeric(38,18) NOT NULL,
    external_ref text,
    confirm_ref text,
    credited_at timestamp with time zone,
    response_body jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    CONSTRAINT ck_rooroo_record_ledger CHECK (((ledger_provider ~ '^[A-Za-z0-9_.-]{1,64}$'::text) AND (ledger_cpty_org ~ '^[A-Za-z0-9_.-]{1,64}$'::text) AND (ledger_cpty_account ~ '^[A-Za-z0-9_.-]{1,64}$'::text))),
    CONSTRAINT rooroo_record_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT rooroo_record_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT rooroo_record_rooroo_deposit_id_check CHECK ((btrim(rooroo_deposit_id) <> ''::text))
);

ALTER TABLE stp.rooroo_record ALTER COLUMN rooroo_record_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.rooroo_record_rooroo_record_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.rooroo_session (
    connection_id smallint NOT NULL,
    connection_version text NOT NULL,
    token_enc text NOT NULL,
    obtained_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT rooroo_session_check CHECK ((expires_at > obtained_at)),
    CONSTRAINT rooroo_session_connection_version_check CHECK ((connection_version ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT rooroo_session_token_enc_check CHECK ((token_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text))
);

CREATE TABLE stp.status_history (
    history_id bigint NOT NULL,
    txn_id uuid NOT NULL,
    from_status text,
    to_status text NOT NULL,
    wc_reason text,
    changed_by uuid NOT NULL,
    note text,
    changed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_history_wc_reason CHECK (((to_status = 'WAITING_CONFIRM'::text) = (wc_reason IS NOT NULL)))
);

ALTER TABLE stp.status_history ALTER COLUMN history_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.status_history_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.withdrawal_entry_lock (
    customer_id uuid NOT NULL,
    session_token uuid NOT NULL,
    held_by uuid NOT NULL,
    acquired_at timestamp with time zone NOT NULL,
    renewed_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    hard_expires_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_entry_lock_times CHECK (((hard_expires_at > acquired_at) AND (expires_at <= hard_expires_at)))
);

CREATE TABLE stp.withdrawal_rooroo_call (
    call_id bigint NOT NULL,
    withdrawal_id uuid NOT NULL,
    attempt_no smallint NOT NULL,
    endpoint text NOT NULL,
    request_body jsonb NOT NULL,
    response_body jsonb,
    http_status smallint,
    result text NOT NULL,
    error_message text,
    called_at timestamp with time zone DEFAULT now() NOT NULL,
    duration_ms integer NOT NULL,
    CONSTRAINT ck_withdrawal_call_error CHECK (((result = 'SUCCESS'::text) = (error_message IS NULL))),
    CONSTRAINT withdrawal_rooroo_call_attempt_no_check CHECK ((attempt_no >= 1)),
    CONSTRAINT withdrawal_rooroo_call_duration_ms_check CHECK ((duration_ms >= 0)),
    CONSTRAINT withdrawal_rooroo_call_http_status_check CHECK (((http_status >= 100) AND (http_status <= 599)))
);

ALTER TABLE stp.withdrawal_rooroo_call ALTER COLUMN call_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.withdrawal_rooroo_call_call_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.withdrawal_status_history (
    history_id bigint NOT NULL,
    withdrawal_id uuid NOT NULL,
    from_status text,
    to_status text NOT NULL,
    changed_by uuid NOT NULL,
    reason text,
    changed_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE stp.withdrawal_status_history ALTER COLUMN history_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stp.withdrawal_status_history_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stp.withdrawal_transaction (
    withdrawal_id uuid NOT NULL,
    external_transaction_id text NOT NULL,
    idempotency_key text NOT NULL,
    customer_id uuid NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    currency text NOT NULL,
    amount numeric(38,18) NOT NULL,
    note text,
    status text NOT NULL,
    failure_reason text,
    attempt_count smallint DEFAULT 0 NOT NULL,
    rooroo_available numeric(38,18) NOT NULL,
    reserved_amount numeric(38,18) NOT NULL,
    checked_at timestamp with time zone NOT NULL,
    rooroo_transaction_id text,
    balance_after numeric(38,18),
    available_after numeric(38,18),
    request_body jsonb NOT NULL,
    entered_by uuid NOT NULL,
    approval_request_id uuid,
    approved_by uuid,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    resolution_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_done_has_id CHECK (((status <> 'DONE'::text) OR (rooroo_transaction_id IS NOT NULL) OR (resolved_by IS NOT NULL))),
    CONSTRAINT ck_failure_reason CHECK ((((status = ANY (ARRAY['FAILED'::text, 'NEEDS_REVIEW'::text])) = (failure_reason IS NOT NULL)) AND ((failure_reason IS NULL) OR (btrim(failure_reason) <> ''::text)))),
    CONSTRAINT ck_resolution CHECK ((((resolved_by IS NULL) = (resolved_at IS NULL)) AND ((resolved_by IS NULL) = (resolution_note IS NULL)) AND ((resolved_by IS NULL) OR ((status = ANY (ARRAY['DONE'::text, 'FAILED'::text])) AND (char_length(btrim(resolution_note)) >= 5))))),
    CONSTRAINT ck_withdrawal_approval CHECK ((((approval_request_id IS NULL) = (approved_by IS NULL)) AND ((approved_by IS NULL) OR (approved_by <> entered_by)))),
    CONSTRAINT withdrawal_transaction_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT withdrawal_transaction_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT withdrawal_transaction_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT withdrawal_transaction_external_transaction_id_check CHECK ((external_transaction_id ~ '^[A-Za-z0-9_.-]{1,64}$'::text)),
    CONSTRAINT withdrawal_transaction_idempotency_key_check CHECK ((btrim(idempotency_key) <> ''::text)),
    CONSTRAINT withdrawal_transaction_reserved_amount_check CHECK ((reserved_amount >= (0)::numeric))
);

CREATE TABLE stp.zai_credential (
    credential_id uuid NOT NULL,
    name text NOT NULL,
    environment text NOT NULL,
    token_url text NOT NULL,
    core_api_url text NOT NULL,
    platform_api_url text NOT NULL,
    client_id_enc text NOT NULL,
    client_secret_enc text NOT NULL,
    scope_enc text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    enabled_at timestamp with time zone,
    enabled_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_zai_credential_enabled CHECK ((((enabled_at IS NULL) = (enabled_by IS NULL)) AND ((NOT enabled) OR (enabled_at IS NOT NULL)))),
    CONSTRAINT zai_credential_client_id_enc_check CHECK ((client_id_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text)),
    CONSTRAINT zai_credential_client_secret_enc_check CHECK ((client_secret_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text)),
    CONSTRAINT zai_credential_core_api_url_check CHECK ((core_api_url ~ '^https://\S+[^/\s]$'::text)),
    CONSTRAINT zai_credential_environment_check CHECK ((environment = ANY (ARRAY['PRODUCTION'::text, 'PRELIVE'::text]))),
    CONSTRAINT zai_credential_name_check CHECK (((btrim(name) <> ''::text) AND (name = btrim(name)) AND (char_length(name) <= 100))),
    CONSTRAINT zai_credential_platform_api_url_check CHECK ((platform_api_url ~ '^https://\S+[^/\s]$'::text)),
    CONSTRAINT zai_credential_scope_enc_check CHECK ((scope_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'::text)),
    CONSTRAINT zai_credential_token_url_check CHECK ((token_url ~ '^https://\S+[^/\s]$'::text))
);

CREATE TABLE stp.zai_customer_link (
    link_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    environment text NOT NULL,
    zai_user_id text NOT NULL,
    origin text NOT NULL,
    display_name text,
    wallet_account_id text,
    virtual_account_id text,
    va_routing_number text,
    va_account_number text,
    va_status text,
    verification_state text,
    held_state boolean,
    state_refreshed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    bpay_biller_code text,
    bpay_crn text,
    CONSTRAINT ck_zai_link_bpay_together CHECK (((bpay_biller_code IS NULL) = (bpay_crn IS NULL))),
    CONSTRAINT ck_zai_link_va_needs_wallet CHECK (((virtual_account_id IS NULL) OR (wallet_account_id IS NOT NULL))),
    CONSTRAINT ck_zai_link_va_together CHECK ((((virtual_account_id IS NULL) = (va_routing_number IS NULL)) AND ((virtual_account_id IS NULL) = (va_account_number IS NULL)) AND ((virtual_account_id IS NULL) = (va_status IS NULL)))),
    CONSTRAINT zai_customer_link_environment_check CHECK ((environment = ANY (ARRAY['PRODUCTION'::text, 'PRELIVE'::text]))),
    CONSTRAINT zai_customer_link_origin_check CHECK ((origin = ANY (ARRAY['CREATED'::text, 'LINKED'::text]))),
    CONSTRAINT zai_customer_link_va_status_check CHECK (((va_status IS NULL) OR (va_status = ANY (ARRAY['pending_activation'::text, 'active'::text, 'activation_failed'::text, 'disabled'::text, 'closed'::text])))),
    CONSTRAINT zai_customer_link_wallet_account_id_check CHECK (((wallet_account_id IS NULL) OR ((wallet_account_id = btrim(wallet_account_id)) AND (wallet_account_id <> ''::text)))),
    CONSTRAINT zai_customer_link_zai_user_id_check CHECK (((zai_user_id = btrim(zai_user_id)) AND (zai_user_id <> ''::text)))
);


-- ======================================================================================
-- schema risk：函数与表
-- ======================================================================================

CREATE FUNCTION risk.ack_inbox_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION risk.decision_inbox_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION risk.forbid_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION '% on %.% is not allowed', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$;

CREATE FUNCTION risk.grant_vendor_access(p_role name) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA risk TO %I', p_role);
  EXECUTE format('GRANT SELECT ON risk.v_open_review, risk.v_inbox_result, risk.v_completion_report, risk.v_completion_ack_result TO %I', p_role);
  EXECUTE format('GRANT INSERT (request_no, decision, reason, vendor_ref, payload_hash, vendor_event_id) ON risk.review_decision_inbox TO %I', p_role);
  EXECUTE format('GRANT INSERT (request_no, ack, reason, report_hash, vendor_event_id) ON risk.completion_ack_inbox TO %I', p_role);
END $$;

CREATE FUNCTION risk.report_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE FUNCTION risk.review_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

CREATE TABLE risk.completion_ack_inbox (
    inbox_id bigint NOT NULL,
    request_no text NOT NULL,
    ack text NOT NULL,
    reason text,
    report_hash text NOT NULL,
    vendor_event_id text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    report_id uuid,
    processing_state text DEFAULT 'PENDING'::text NOT NULL,
    result text,
    processed_at timestamp with time zone,
    CONSTRAINT ck_ack_inbox_done CHECK (((processing_state = 'DONE'::text) = ((result IS NOT NULL) AND (processed_at IS NOT NULL)))),
    CONSTRAINT completion_ack_inbox_ack_check CHECK ((ack = ANY (ARRAY['CONFIRMED'::text, 'DISCREPANCY'::text]))),
    CONSTRAINT completion_ack_inbox_processing_state_check CHECK ((processing_state = ANY (ARRAY['PENDING'::text, 'DONE'::text]))),
    CONSTRAINT completion_ack_inbox_report_hash_check CHECK ((btrim(report_hash) <> ''::text)),
    CONSTRAINT completion_ack_inbox_request_no_check CHECK ((btrim(request_no) <> ''::text)),
    CONSTRAINT completion_ack_inbox_vendor_event_id_check CHECK ((btrim(vendor_event_id) <> ''::text))
);

ALTER TABLE risk.completion_ack_inbox ALTER COLUMN inbox_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME risk.completion_ack_inbox_inbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE risk.completion_report (
    report_id uuid NOT NULL,
    review_id uuid NOT NULL,
    request_no text NOT NULL,
    deposit_txn_id uuid,
    withdrawal_id uuid,
    direction text NOT NULL,
    customer_id uuid NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    currency text NOT NULL,
    amount numeric(38,18) NOT NULL,
    external_transaction_id text NOT NULL,
    rooroo_transaction_id text,
    confirm_source text NOT NULL,
    completed_at timestamp with time zone NOT NULL,
    report_payload jsonb NOT NULL,
    report_hash text NOT NULL,
    ack_state text DEFAULT 'PENDING'::text NOT NULL,
    acked_at timestamp with time zone,
    ack_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_report_ack CHECK (((ack_state = 'PENDING'::text) = (acked_at IS NULL))),
    CONSTRAINT ck_report_direction CHECK (((direction = 'CREDIT'::text) = (deposit_txn_id IS NOT NULL))),
    CONSTRAINT ck_report_subject CHECK (((deposit_txn_id IS NULL) <> (withdrawal_id IS NULL))),
    CONSTRAINT completion_report_ack_state_check CHECK ((ack_state = ANY (ARRAY['PENDING'::text, 'CONFIRMED'::text, 'DISCREPANCY'::text]))),
    CONSTRAINT completion_report_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT completion_report_confirm_source_check CHECK ((btrim(confirm_source) <> ''::text)),
    CONSTRAINT completion_report_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT completion_report_direction_check CHECK ((direction = ANY (ARRAY['CREDIT'::text, 'DEBIT'::text]))),
    CONSTRAINT completion_report_report_hash_check CHECK ((report_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT completion_report_report_payload_check CHECK ((jsonb_typeof(report_payload) = 'object'::text))
);

CREATE TABLE risk.dict_decision_source (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE risk.dict_inbox_result (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE risk.dict_risk_status (
    code text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    sort_order smallint NOT NULL
);

CREATE TABLE risk.review_decision_inbox (
    inbox_id bigint NOT NULL,
    request_no text NOT NULL,
    decision text NOT NULL,
    reason text,
    vendor_ref text,
    payload_hash text NOT NULL,
    vendor_event_id text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    review_id uuid,
    processing_state text DEFAULT 'PENDING'::text NOT NULL,
    result text,
    processed_at timestamp with time zone,
    CONSTRAINT ck_decision_inbox_done CHECK (((processing_state = 'DONE'::text) = ((result IS NOT NULL) AND (processed_at IS NOT NULL)))),
    CONSTRAINT review_decision_inbox_decision_check CHECK ((decision = ANY (ARRAY['APPROVED'::text, 'REJECTED'::text]))),
    CONSTRAINT review_decision_inbox_payload_hash_check CHECK ((btrim(payload_hash) <> ''::text)),
    CONSTRAINT review_decision_inbox_processing_state_check CHECK ((processing_state = ANY (ARRAY['PENDING'::text, 'DONE'::text]))),
    CONSTRAINT review_decision_inbox_request_no_check CHECK ((btrim(request_no) <> ''::text)),
    CONSTRAINT review_decision_inbox_vendor_event_id_check CHECK ((btrim(vendor_event_id) <> ''::text))
);

ALTER TABLE risk.review_decision_inbox ALTER COLUMN inbox_id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME risk.review_decision_inbox_inbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE risk.risk_policy (
    policy_id smallint NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    timeout_minutes_deposit smallint DEFAULT 15 NOT NULL,
    timeout_minutes_withdrawal smallint DEFAULT 15 NOT NULL,
    re_review_enabled boolean DEFAULT true NOT NULL,
    override_min_timeouts smallint DEFAULT 1 NOT NULL,
    completion_ack_overdue_minutes integer DEFAULT 60 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT risk_policy_completion_ack_overdue_minutes_check CHECK ((completion_ack_overdue_minutes > 0)),
    CONSTRAINT risk_policy_override_min_timeouts_check CHECK ((override_min_timeouts >= 1)),
    CONSTRAINT risk_policy_policy_id_check CHECK ((policy_id = 1)),
    CONSTRAINT risk_policy_timeout_minutes_deposit_check CHECK ((timeout_minutes_deposit > 0)),
    CONSTRAINT risk_policy_timeout_minutes_withdrawal_check CHECK ((timeout_minutes_withdrawal > 0))
);

CREATE TABLE risk.risk_review (
    review_id uuid NOT NULL,
    request_no text NOT NULL,
    deposit_txn_id uuid,
    withdrawal_id uuid,
    direction text NOT NULL,
    customer_id uuid NOT NULL,
    ledger_provider text NOT NULL,
    ledger_cpty_org text NOT NULL,
    ledger_cpty_account text NOT NULL,
    currency text NOT NULL,
    amount numeric(38,18) NOT NULL,
    external_transaction_id text NOT NULL,
    payload jsonb NOT NULL,
    payload_hash text NOT NULL,
    status text NOT NULL,
    previous_review_id uuid,
    decided_at timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    decision_source text,
    vendor_ref text,
    decision_reason text,
    approval_request_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    CONSTRAINT ck_review_approved CHECK (((status <> 'APPROVED'::text) OR ((decision_source = 'VENDOR'::text) AND (vendor_ref IS NOT NULL) AND (btrim(vendor_ref) <> ''::text)) OR ((decision_source = 'LOCAL_APPROVAL'::text) AND (approval_request_id IS NOT NULL) AND (decision_reason IS NOT NULL) AND (btrim(decision_reason) <> ''::text)))),
    CONSTRAINT ck_review_decided CHECK ((((status <> ALL (ARRAY['APPROVED'::text, 'REJECTED'::text])) OR ((decided_at IS NOT NULL) AND (decision_source IS NOT NULL))) AND ((status <> ALL (ARRAY['SENT'::text, 'TIMEOUT'::text])) OR (decided_at IS NULL)))),
    CONSTRAINT ck_review_direction CHECK (((direction = 'CREDIT'::text) = (deposit_txn_id IS NOT NULL))),
    CONSTRAINT ck_review_rejected CHECK (((status <> 'REJECTED'::text) OR (decision_source = 'VENDOR'::text))),
    CONSTRAINT ck_review_subject CHECK (((deposit_txn_id IS NULL) <> (withdrawal_id IS NULL))),
    CONSTRAINT risk_review_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT risk_review_currency_check CHECK (((currency = btrim(currency)) AND (currency <> ''::text))),
    CONSTRAINT risk_review_direction_check CHECK ((direction = ANY (ARRAY['CREDIT'::text, 'DEBIT'::text]))),
    CONSTRAINT risk_review_external_transaction_id_check CHECK ((btrim(external_transaction_id) <> ''::text)),
    CONSTRAINT risk_review_ledger_cpty_account_check CHECK ((btrim(ledger_cpty_account) <> ''::text)),
    CONSTRAINT risk_review_ledger_cpty_org_check CHECK ((btrim(ledger_cpty_org) <> ''::text)),
    CONSTRAINT risk_review_ledger_provider_check CHECK ((btrim(ledger_provider) <> ''::text)),
    CONSTRAINT risk_review_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT risk_review_payload_hash_check CHECK ((payload_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT risk_review_request_no_check CHECK ((request_no ~ '^\S+$'::text))
);

CREATE VIEW risk.v_completion_ack_result WITH (security_barrier='true') AS
 SELECT i.request_no,
    i.vendor_event_id,
    i.received_at,
    i.processing_state,
    i.result,
    i.processed_at
   FROM risk.completion_ack_inbox i;

CREATE VIEW risk.v_completion_report WITH (security_barrier='true') AS
 SELECT c.request_no,
    c.direction,
    c.currency,
    c.amount,
    c.external_transaction_id,
    c.rooroo_transaction_id,
    c.confirm_source,
    c.completed_at,
    c.report_hash,
    c.report_payload
   FROM risk.completion_report c
  WHERE ((c.ack_state = 'PENDING'::text) AND ( SELECT p.enabled
           FROM risk.risk_policy p
          WHERE (p.policy_id = 1)));

CREATE VIEW risk.v_inbox_result WITH (security_barrier='true') AS
 SELECT i.request_no,
    i.vendor_event_id,
    i.received_at,
    i.processing_state,
    i.result,
    i.processed_at
   FROM risk.review_decision_inbox i;

CREATE VIEW risk.v_open_review WITH (security_barrier='true') AS
 SELECT r.request_no,
    r.direction,
    r.payload,
    r.payload_hash,
    r.created_at,
    r.expires_at,
    (r.payload ->> 'resubmission_of'::text) AS resubmission_of
   FROM risk.risk_review r
  WHERE ((r.status = 'SENT'::text) AND (r.expires_at > now()) AND ( SELECT p.enabled
           FROM risk.risk_policy p
          WHERE (p.policy_id = 1)));


-- ======================================================================================
-- schema audit：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY audit.chain_anchor
    ADD CONSTRAINT chain_anchor_pkey PRIMARY KEY (anchor_id);

ALTER TABLE ONLY audit.chain_head
    ADD CONSTRAINT chain_head_pkey PRIMARY KEY (head_id);

ALTER TABLE ONLY audit.dict_event_category
    ADD CONSTRAINT dict_event_category_pkey PRIMARY KEY (code);

ALTER TABLE ONLY audit.dict_event_type
    ADD CONSTRAINT dict_event_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY audit.dict_outcome
    ADD CONSTRAINT dict_outcome_pkey PRIMARY KEY (code);

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT event_log_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT uq_event_hash UNIQUE (event_id, row_hash);

ALTER TABLE ONLY audit.dict_event_type
    ADD CONSTRAINT uq_event_type_category UNIQUE (code, category);

CREATE INDEX ix_anchor_event ON audit.chain_anchor USING btree (last_event_id, last_row_hash);

CREATE INDEX ix_event_actor ON audit.event_log USING btree (actor_user_id, occurred_at) WHERE (actor_user_id IS NOT NULL);

CREATE INDEX ix_event_approval ON audit.event_log USING btree (approval_request_id) WHERE (approval_request_id IS NOT NULL);

CREATE INDEX ix_event_category ON audit.event_log USING btree (category, event_type);

CREATE INDEX ix_event_object ON audit.event_log USING btree (object_table, object_id, occurred_at) WHERE (object_table IS NOT NULL);

CREATE INDEX ix_event_outcome ON audit.event_log USING btree (outcome, occurred_at) WHERE (outcome <> 'SUCCESS'::text);

CREATE INDEX ix_event_request ON audit.event_log USING btree (request_id);

CREATE INDEX ix_event_session ON audit.event_log USING btree (session_id) WHERE (session_id IS NOT NULL);

CREATE INDEX ix_event_time ON audit.event_log USING btree (occurred_at);

CREATE INDEX ix_event_txid ON audit.event_log USING btree (txid);

CREATE INDEX ix_event_type ON audit.event_log USING btree (event_type, occurred_at);

CREATE INDEX ix_event_type_category ON audit.dict_event_type USING btree (category);

CREATE TRIGGER trg_anchor_append_only BEFORE DELETE OR UPDATE ON audit.chain_anchor FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_anchor_no_truncate BEFORE TRUNCATE ON audit.chain_anchor FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_chain_head_guard BEFORE DELETE OR UPDATE ON audit.chain_head FOR EACH ROW EXECUTE FUNCTION audit.protect_chain_head();

CREATE TRIGGER trg_chain_head_no_truncate BEFORE TRUNCATE ON audit.chain_head FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_event_actor BEFORE INSERT ON audit.event_log FOR EACH ROW EXECUTE FUNCTION audit.check_actor();

CREATE TRIGGER trg_event_append_only BEFORE DELETE OR UPDATE ON audit.event_log FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_event_chain BEFORE INSERT ON audit.event_log FOR EACH ROW EXECUTE FUNCTION audit.chain_event();

CREATE TRIGGER trg_event_no_truncate BEFORE TRUNCATE ON audit.event_log FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();


-- ======================================================================================
-- schema iam：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY iam.approval_policy
    ADD CONSTRAINT approval_policy_pkey PRIMARY KEY (request_type);

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_pkey PRIMARY KEY (request_id);

ALTER TABLE ONLY iam.dict_approval_mode
    ADD CONSTRAINT dict_approval_mode_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_auth_method
    ADD CONSTRAINT dict_auth_method_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_permission_group
    ADD CONSTRAINT dict_permission_group_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_request_status
    ADD CONSTRAINT dict_request_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_request_type
    ADD CONSTRAINT dict_request_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_secret_kind
    ADD CONSTRAINT dict_secret_kind_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_session_end_reason
    ADD CONSTRAINT dict_session_end_reason_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_user_status
    ADD CONSTRAINT dict_user_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.dict_user_type
    ADD CONSTRAINT dict_user_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY iam.ip_allowlist
    ADD CONSTRAINT ip_allowlist_pkey PRIMARY KEY (allow_id);

ALTER TABLE ONLY iam.local_credential
    ADD CONSTRAINT local_credential_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY iam.permission
    ADD CONSTRAINT permission_pkey PRIMARY KEY (permission_code);

ALTER TABLE ONLY iam.role_permission
    ADD CONSTRAINT role_permission_pkey PRIMARY KEY (role_id, permission_code);

ALTER TABLE ONLY iam.role
    ADD CONSTRAINT role_pkey PRIMARY KEY (role_id);

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT secret_registry_pkey PRIMARY KEY (secret_code);

ALTER TABLE ONLY iam.security_policy
    ADD CONSTRAINT security_policy_pkey PRIMARY KEY (policy_id);

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (session_id);

ALTER TABLE ONLY iam.sso_identity
    ADD CONSTRAINT sso_identity_pkey PRIMARY KEY (provider_code, subject);

ALTER TABLE ONLY iam.sso_provider
    ADD CONSTRAINT sso_provider_pkey PRIMARY KEY (provider_code);

ALTER TABLE ONLY iam.ip_allowlist
    ADD CONSTRAINT uq_ip_allowlist_cidr UNIQUE (cidr);

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT uq_request_people UNIQUE (request_id, requested_by, decided_by);

ALTER TABLE ONLY iam.role
    ADD CONSTRAINT uq_role_code UNIQUE (role_code);

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT uq_secret_ref UNIQUE (secret_ref);

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT uq_session_token UNIQUE (token_hash);

ALTER TABLE ONLY iam.sso_provider
    ADD CONSTRAINT uq_sso_issuer UNIQUE (issuer_url);

ALTER TABLE ONLY iam.sso_identity
    ADD CONSTRAINT uq_sso_user_provider UNIQUE (user_id, provider_code);

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT uq_user_type UNIQUE (user_id, user_type);

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT uq_user_username UNIQUE (username);

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT user_account_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY iam.user_role
    ADD CONSTRAINT user_role_pkey PRIMARY KEY (user_id, role_id);

CREATE INDEX ix_approval_policy_by ON iam.approval_policy USING btree (updated_by);

CREATE INDEX ix_ip_allowlist_created_by ON iam.ip_allowlist USING btree (created_by);

CREATE INDEX ix_ip_allowlist_updated_by ON iam.ip_allowlist USING btree (updated_by);

CREATE INDEX ix_permission_group ON iam.permission USING btree (perm_group);

CREATE INDEX ix_request_customer ON iam.approval_request USING btree (customer_id) WHERE (customer_id IS NOT NULL);

CREATE INDEX ix_request_decided_by ON iam.approval_request USING btree (decided_by) WHERE (decided_by IS NOT NULL);

CREATE INDEX ix_request_decided_txid ON iam.approval_request USING btree (decided_txid) WHERE (decided_txid IS NOT NULL);

CREATE INDEX ix_request_entry ON iam.approval_request USING btree (entry_id, customer_id) WHERE (entry_id IS NOT NULL);

CREATE INDEX ix_request_requested_by ON iam.approval_request USING btree (requested_by, requested_at);

CREATE INDEX ix_request_role ON iam.approval_request USING btree (role_id) WHERE (role_id IS NOT NULL);

CREATE INDEX ix_request_status ON iam.approval_request USING btree (status, requested_at);

CREATE INDEX ix_request_target_user ON iam.approval_request USING btree (target_user_id) WHERE (target_user_id IS NOT NULL);

CREATE INDEX ix_request_txn ON iam.approval_request USING btree (txn_id) WHERE (txn_id IS NOT NULL);

CREATE INDEX ix_request_type_approve_perm ON iam.dict_request_type USING btree (approve_permission);

CREATE INDEX ix_request_type_maker_perm ON iam.dict_request_type USING btree (maker_permission);

CREATE INDEX ix_role_created_by ON iam.role USING btree (created_by);

CREATE INDEX ix_role_permission_by ON iam.role_permission USING btree (granted_by);

CREATE INDEX ix_role_permission_perm ON iam.role_permission USING btree (permission_code);

CREATE INDEX ix_role_updated_by ON iam.role USING btree (updated_by);

CREATE INDEX ix_secret_channel ON iam.secret_registry USING btree (channel_code) WHERE (channel_code IS NOT NULL);

CREATE INDEX ix_secret_kind ON iam.secret_registry USING btree (kind);

CREATE INDEX ix_secret_owner ON iam.secret_registry USING btree (owner_user_id);

CREATE INDEX ix_secret_updated_by ON iam.secret_registry USING btree (updated_by);

CREATE INDEX ix_session_ended_by ON iam.session USING btree (ended_by) WHERE (ended_by IS NOT NULL);

CREATE INDEX ix_session_sso_provider ON iam.session USING btree (sso_provider) WHERE (sso_provider IS NOT NULL);

CREATE INDEX ix_session_user_created ON iam.session USING btree (user_id, created_at);

CREATE INDEX ix_session_user_open ON iam.session USING btree (user_id) WHERE (ended_at IS NULL);

CREATE INDEX ix_sso_identity_linked_by ON iam.sso_identity USING btree (linked_by);

CREATE INDEX ix_sso_provider_updated_by ON iam.sso_provider USING btree (updated_by);

CREATE INDEX ix_user_created_by ON iam.user_account USING btree (created_by);

CREATE INDEX ix_user_role_by ON iam.user_role USING btree (granted_by);

CREATE INDEX ix_user_role_role ON iam.user_role USING btree (role_id);

CREATE INDEX ix_user_updated_by ON iam.user_account USING btree (updated_by);

CREATE UNIQUE INDEX ux_request_pending_customer ON iam.approval_request USING btree (customer_id) WHERE ((status = 'PENDING'::text) AND (request_type = 'CUSTOMER_UPDATE'::text));

CREATE UNIQUE INDEX ux_request_pending_entry ON iam.approval_request USING btree (entry_id) WHERE ((status = 'PENDING'::text) AND (request_type = 'WHITELIST_UPDATE'::text));

CREATE UNIQUE INDEX ux_request_pending_manual_entry ON iam.approval_request USING btree (((proposed_data ->> 'event_id'::text))) WHERE ((status = 'PENDING'::text) AND (request_type = 'MANUAL_ENTRY'::text));

CREATE UNIQUE INDEX ux_request_pending_risk_override ON iam.approval_request USING btree (((proposed_data ->> 'review_id'::text))) WHERE ((status = 'PENDING'::text) AND (request_type = 'RISK_OVERRIDE'::text));

CREATE UNIQUE INDEX ux_request_pending_txn ON iam.approval_request USING btree (txn_id) WHERE ((status = 'PENDING'::text) AND (request_type = ANY (ARRAY['DEPOSIT_ASSIGN_CUSTOMER'::text, 'MANUAL_CONFIRM'::text])));

CREATE UNIQUE INDEX ux_request_pending_user ON iam.approval_request USING btree (target_user_id, request_type, COALESCE(role_id, target_user_id)) WHERE ((status = 'PENDING'::text) AND (target_user_id IS NOT NULL));

CREATE UNIQUE INDEX ux_request_pending_withdrawal ON iam.approval_request USING btree (((proposed_data ->> 'event_id'::text))) WHERE ((status = 'PENDING'::text) AND (request_type = 'WITHDRAWAL_ENTRY'::text));

CREATE UNIQUE INDEX ux_user_email ON iam.user_account USING btree (email) WHERE (email IS NOT NULL);

CREATE UNIQUE INDEX ux_user_single_system ON iam.user_account USING btree (user_type) WHERE (user_type = 'SYSTEM'::text);

CREATE CONSTRAINT TRIGGER trg_allowlist_not_empty AFTER DELETE OR UPDATE ON iam.ip_allowlist DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.check_allowlist_not_empty();

CREATE TRIGGER trg_approval_policy_guard BEFORE DELETE OR UPDATE ON iam.approval_policy FOR EACH ROW EXECUTE FUNCTION iam.guard_approval_policy();

CREATE TRIGGER trg_approval_policy_no_truncate BEFORE TRUNCATE ON iam.approval_policy FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE CONSTRAINT TRIGGER trg_audit_approval_policy AFTER UPDATE ON iam.approval_policy DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.require_policy_event();

CREATE CONSTRAINT TRIGGER trg_audit_ip_allowlist AFTER INSERT OR DELETE OR UPDATE ON iam.ip_allowlist DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_local_credential AFTER INSERT OR UPDATE OF password_hash, pepper_version, totp_secret_enc ON iam.local_credential DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_policy AFTER UPDATE ON iam.security_policy DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_request AFTER INSERT OR UPDATE ON iam.approval_request DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_role AFTER INSERT OR UPDATE ON iam.role DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_role_permission AFTER INSERT OR DELETE OR UPDATE ON iam.role_permission DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_secret_registry AFTER INSERT OR DELETE OR UPDATE ON iam.secret_registry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_sso_identity AFTER INSERT OR DELETE OR UPDATE OF user_id, provider_code, subject ON iam.sso_identity DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_sso_provider AFTER INSERT OR UPDATE ON iam.sso_provider DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_user AFTER INSERT OR UPDATE ON iam.user_account DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_user_role AFTER INSERT OR DELETE OR UPDATE ON iam.user_role DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE TRIGGER trg_ip_allowlist_touch BEFORE UPDATE ON iam.ip_allowlist FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_local_credential_approval BEFORE INSERT OR UPDATE ON iam.local_credential FOR EACH ROW EXECUTE FUNCTION iam.require_credential_approval();

CREATE TRIGGER trg_local_touch BEFORE UPDATE ON iam.local_credential FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE CONSTRAINT TRIGGER trg_policy_allowlist AFTER UPDATE ON iam.security_policy DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.check_allowlist_not_empty();

CREATE TRIGGER trg_policy_no_delete BEFORE DELETE ON iam.security_policy FOR EACH ROW EXECUTE FUNCTION iam.protect_policy_row();

CREATE TRIGGER trg_policy_touch BEFORE UPDATE ON iam.security_policy FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_request_guard BEFORE DELETE OR UPDATE ON iam.approval_request FOR EACH ROW EXECUTE FUNCTION iam.guard_request();

CREATE TRIGGER trg_request_new BEFORE INSERT ON iam.approval_request FOR EACH ROW EXECUTE FUNCTION iam.check_new_request();

CREATE TRIGGER trg_request_no_truncate BEFORE TRUNCATE ON iam.approval_request FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_role_permission_admin BEFORE DELETE OR UPDATE ON iam.role_permission FOR EACH ROW EXECUTE FUNCTION iam.protect_admin_permissions();

CREATE TRIGGER trg_role_protect_builtin BEFORE DELETE OR UPDATE ON iam.role FOR EACH ROW EXECUTE FUNCTION iam.protect_builtin_role();

CREATE TRIGGER trg_role_touch BEFORE UPDATE ON iam.role FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_secret_touch BEFORE UPDATE ON iam.secret_registry FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_session_guard BEFORE UPDATE ON iam.session FOR EACH ROW EXECUTE FUNCTION iam.guard_session();

CREATE TRIGGER trg_sso_identity_approval BEFORE INSERT OR UPDATE ON iam.sso_identity FOR EACH ROW EXECUTE FUNCTION iam.require_sso_link_approval();

CREATE TRIGGER trg_sso_provider_touch BEFORE UPDATE ON iam.sso_provider FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE CONSTRAINT TRIGGER trg_user_admin_left AFTER UPDATE OF status ON iam.user_account DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.check_admin_exists();

CREATE TRIGGER trg_user_approval BEFORE INSERT OR UPDATE OF status ON iam.user_account FOR EACH ROW EXECUTE FUNCTION iam.require_user_approval();

CREATE TRIGGER trg_user_disable_sessions AFTER UPDATE OF status ON iam.user_account FOR EACH ROW WHEN (((new.status = 'DISABLED'::text) AND (old.status <> 'DISABLED'::text))) EXECUTE FUNCTION iam.end_sessions_on_disable();

CREATE TRIGGER trg_user_protect_system BEFORE DELETE OR UPDATE ON iam.user_account FOR EACH ROW EXECUTE FUNCTION iam.protect_system_user();

CREATE CONSTRAINT TRIGGER trg_user_role_admin_left AFTER DELETE ON iam.user_role DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION iam.check_admin_exists();

CREATE TRIGGER trg_user_role_approval BEFORE INSERT OR UPDATE ON iam.user_role FOR EACH ROW EXECUTE FUNCTION iam.require_role_grant_approval();

CREATE TRIGGER trg_user_touch BEFORE UPDATE ON iam.user_account FOR EACH ROW EXECUTE FUNCTION stp.touch_row();


-- ======================================================================================
-- schema customer：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT change_log_pkey PRIMARY KEY (change_id);

ALTER TABLE ONLY customer.customer
    ADD CONSTRAINT customer_pkey PRIMARY KEY (customer_id);

ALTER TABLE ONLY customer.dict_customer_status
    ADD CONSTRAINT dict_customer_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY customer.dict_entry_status
    ADD CONSTRAINT dict_entry_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY customer.dict_entry_type
    ADD CONSTRAINT dict_entry_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY customer.dict_operation_type
    ADD CONSTRAINT dict_operation_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT uq_entry_customer UNIQUE (entry_id, customer_id);

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT whitelist_entry_pkey PRIMARY KEY (entry_id);

CREATE INDEX ix_change_log_approval ON customer.change_log USING btree (approval_request_id) WHERE (approval_request_id IS NOT NULL);

CREATE INDEX ix_change_log_approved_by ON customer.change_log USING btree (approved_by) WHERE (approved_by IS NOT NULL);

CREATE INDEX ix_change_log_customer ON customer.change_log USING btree (customer_id, changed_at);

CREATE INDEX ix_change_log_entry ON customer.change_log USING btree (entry_id, customer_id) WHERE (entry_id IS NOT NULL);

CREATE INDEX ix_change_log_operator ON customer.change_log USING btree (operator_id, changed_at);

CREATE INDEX ix_customer_created_by ON customer.customer USING btree (created_by);

CREATE INDEX ix_customer_updated_by ON customer.customer USING btree (updated_by);

CREATE INDEX ix_whitelist_created_by ON customer.whitelist_entry USING btree (created_by);

CREATE INDEX ix_whitelist_crypto_account ON customer.whitelist_entry USING btree (network, address, COALESCE(memo_tag, ''::text)) WHERE ((status = 'ACTIVE'::text) AND (entry_type = 'CRYPTO_ADDRESS'::text));

CREATE INDEX ix_whitelist_customer ON customer.whitelist_entry USING btree (customer_id);

CREATE INDEX ix_whitelist_fiat_account ON customer.whitelist_entry USING btree (institution_code, account_number) WHERE ((status = 'ACTIVE'::text) AND (entry_type = 'FIAT_ACCOUNT'::text));

CREATE INDEX ix_whitelist_updated_by ON customer.whitelist_entry USING btree (updated_by);

CREATE UNIQUE INDEX ux_customer_ledger ON customer.customer USING btree (ledger_provider, ledger_cpty_org, ledger_cpty_account);

CREATE UNIQUE INDEX ux_whitelist_crypto_active ON customer.whitelist_entry USING btree (customer_id, network, address, COALESCE(memo_tag, ''::text), upper(currency)) WHERE ((status = 'ACTIVE'::text) AND (entry_type = 'CRYPTO_ADDRESS'::text));

CREATE UNIQUE INDEX ux_whitelist_fiat_active ON customer.whitelist_entry USING btree (customer_id, institution_code, account_number, upper(currency)) WHERE ((status = 'ACTIVE'::text) AND (entry_type = 'FIAT_ACCOUNT'::text));

CREATE CONSTRAINT TRIGGER trg_audit_customer AFTER INSERT OR UPDATE ON customer.customer DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_whitelist AFTER INSERT OR UPDATE ON customer.whitelist_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE TRIGGER trg_change_log_append_only BEFORE DELETE OR UPDATE ON customer.change_log FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_change_log_no_truncate BEFORE TRUNCATE ON customer.change_log FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_change_log_request BEFORE INSERT ON customer.change_log FOR EACH ROW EXECUTE FUNCTION customer.check_change_log_request();

CREATE CONSTRAINT TRIGGER trg_customer_approval AFTER INSERT OR UPDATE ON customer.customer DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer.require_change_approval();

CREATE CONSTRAINT TRIGGER trg_customer_change_log AFTER INSERT OR UPDATE ON customer.customer DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer.require_change_log();

CREATE TRIGGER trg_customer_deleted_guard BEFORE UPDATE ON customer.customer FOR EACH ROW EXECUTE FUNCTION customer.guard_deleted_customer();

CREATE TRIGGER trg_customer_ledger_frozen BEFORE UPDATE OF ledger_provider, ledger_cpty_org, ledger_cpty_account ON customer.customer FOR EACH ROW EXECUTE FUNCTION customer.ledger_frozen_once_used();

CREATE TRIGGER trg_customer_touch BEFORE UPDATE ON customer.customer FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE CONSTRAINT TRIGGER trg_whitelist_approval AFTER INSERT OR UPDATE ON customer.whitelist_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer.require_change_approval();

CREATE CONSTRAINT TRIGGER trg_whitelist_change_log AFTER INSERT OR UPDATE ON customer.whitelist_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION customer.require_change_log();

CREATE TRIGGER trg_whitelist_normalise BEFORE INSERT OR UPDATE ON customer.whitelist_entry FOR EACH ROW EXECUTE FUNCTION customer.whitelist_normalise();

CREATE TRIGGER trg_whitelist_open_customer BEFORE INSERT OR UPDATE OF status ON customer.whitelist_entry FOR EACH ROW EXECUTE FUNCTION customer.require_open_customer_for_entry();

CREATE TRIGGER trg_whitelist_shared_account BEFORE INSERT OR UPDATE OF status ON customer.whitelist_entry FOR EACH ROW EXECUTE FUNCTION customer.require_shared_account_reason();

CREATE TRIGGER trg_whitelist_touch BEFORE UPDATE ON customer.whitelist_entry FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_whitelist_type_frozen BEFORE UPDATE OF entry_type ON customer.whitelist_entry FOR EACH ROW EXECUTE FUNCTION customer.whitelist_type_frozen();


-- ======================================================================================
-- schema raw：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY raw.adaptor_error
    ADD CONSTRAINT adaptor_error_pkey PRIMARY KEY (error_id);

ALTER TABLE ONLY raw.dict_adaptor_result
    ADD CONSTRAINT dict_adaptor_result_pkey PRIMARY KEY (code);

ALTER TABLE ONLY raw.dict_error_resolution
    ADD CONSTRAINT dict_error_resolution_pkey PRIMARY KEY (code);

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT raw_message_pkey PRIMARY KEY (raw_message_id);

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT uq_raw_id_channel UNIQUE (raw_message_id, channel_code);

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT uq_raw_message_source_event UNIQUE (source_address, event_id);

CREATE INDEX ix_adaptor_error_open ON raw.adaptor_error USING btree (occurred_at) WHERE (resolution = 'OPEN'::text);

CREATE INDEX ix_adaptor_error_raw ON raw.adaptor_error USING btree (raw_message_id);

CREATE INDEX ix_adaptor_error_resolved_by ON raw.adaptor_error USING btree (resolved_by) WHERE (resolved_by IS NOT NULL);

CREATE INDEX ix_raw_message_channel_received ON raw.raw_message USING btree (channel_code, received_at);

CREATE INDEX ix_raw_message_entered_by ON raw.raw_message USING btree (entered_by) WHERE (entered_by IS NOT NULL);

CREATE INDEX ix_raw_message_pending ON raw.raw_message USING btree (received_at) WHERE (adaptor_result = 'RECEIVED'::text);

CREATE INDEX ix_raw_message_source ON raw.raw_message USING btree (channel_code, source_address);

CREATE UNIQUE INDEX ux_adaptor_error_open ON raw.adaptor_error USING btree (raw_message_id) WHERE (resolution = 'OPEN'::text);

CREATE CONSTRAINT TRIGGER trg_audit_manual_raw AFTER INSERT ON raw.raw_message DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.channel_code = 'MANUAL'::text)) EXECUTE FUNCTION raw.require_manual_entry_event();

CREATE CONSTRAINT TRIGGER trg_raw_converted_has_deposit AFTER INSERT OR UPDATE OF adaptor_result ON raw.raw_message DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION raw.check_converted_matches_deposit();

CREATE TRIGGER trg_raw_manual_approval BEFORE INSERT ON raw.raw_message FOR EACH ROW WHEN ((new.channel_code = 'MANUAL'::text)) EXECUTE FUNCTION raw.require_manual_entry_approval();

CREATE TRIGGER trg_raw_manual_entry BEFORE INSERT ON raw.raw_message FOR EACH ROW WHEN ((new.channel_code = 'MANUAL'::text)) EXECUTE FUNCTION raw.check_manual_entry();

CREATE TRIGGER trg_raw_message_frozen BEFORE UPDATE OF channel_code, source_address, event_id, payload_text, payload, entered_by ON raw.raw_message FOR EACH ROW EXECUTE FUNCTION raw.raw_message_frozen();

CREATE CONSTRAINT TRIGGER trg_raw_parse_failed_listed AFTER INSERT OR UPDATE OF adaptor_result ON raw.raw_message DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION raw.check_parse_failed_listed();


-- ======================================================================================
-- schema stp：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY stp.channel
    ADD CONSTRAINT channel_pkey PRIMARY KEY (channel_code);

ALTER TABLE ONLY stp.channel_rail
    ADD CONSTRAINT channel_rail_pkey PRIMARY KEY (channel_code, rail);

ALTER TABLE ONLY stp.channel_source
    ADD CONSTRAINT channel_source_pkey PRIMARY KEY (channel_code, source_address);

ALTER TABLE ONLY stp.channel_source
    ADD CONSTRAINT channel_source_source_address_key UNIQUE (source_address);

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT customer_match_attempt_pkey PRIMARY KEY (attempt_id);

ALTER TABLE ONLY stp.customer_match_candidate
    ADD CONSTRAINT customer_match_candidate_pkey PRIMARY KEY (attempt_id, whitelist_entry_id);

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT deposit_match_pkey PRIMARY KEY (match_id);

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT deposit_transaction_pkey PRIMARY KEY (txn_id);

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT deposit_transaction_raw_message_id_key UNIQUE (raw_message_id);

ALTER TABLE ONLY stp.dict_call_result
    ADD CONSTRAINT dict_call_result_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_call_type
    ADD CONSTRAINT dict_call_type_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_channel_status
    ADD CONSTRAINT dict_channel_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_customer_match_method
    ADD CONSTRAINT dict_customer_match_method_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_customer_match_result
    ADD CONSTRAINT dict_customer_match_result_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_match_method
    ADD CONSTRAINT dict_match_method_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_match_status
    ADD CONSTRAINT dict_match_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_rail
    ADD CONSTRAINT dict_rail_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_rooroo_source
    ADD CONSTRAINT dict_rooroo_source_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_txn_status
    ADD CONSTRAINT dict_txn_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_wc_reason
    ADD CONSTRAINT dict_wc_reason_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.dict_withdrawal_status
    ADD CONSTRAINT dict_withdrawal_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY stp.history_event_backfill
    ADD CONSTRAINT history_event_backfill_pkey PRIMARY KEY (ledger_provider, ledger_cpty_org, ledger_cpty_account);

ALTER TABLE ONLY stp.history_event
    ADD CONSTRAINT history_event_pkey PRIMARY KEY (transaction_id);

ALTER TABLE ONLY stp.history_event_sync_state
    ADD CONSTRAINT history_event_sync_state_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stp.ledger_balance
    ADD CONSTRAINT ledger_balance_pkey PRIMARY KEY (ledger_provider, ledger_cpty_org, ledger_cpty_account, currency);

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT rooroo_call_log_pkey PRIMARY KEY (call_id);

ALTER TABLE ONLY stp.rooroo_connection
    ADD CONSTRAINT rooroo_connection_pkey PRIMARY KEY (connection_id);

ALTER TABLE ONLY stp.rooroo_record
    ADD CONSTRAINT rooroo_record_call_id_key UNIQUE (call_id);

ALTER TABLE ONLY stp.rooroo_record
    ADD CONSTRAINT rooroo_record_pkey PRIMARY KEY (rooroo_record_id);

ALTER TABLE ONLY stp.rooroo_record
    ADD CONSTRAINT rooroo_record_rooroo_deposit_id_key UNIQUE (rooroo_deposit_id);

ALTER TABLE ONLY stp.rooroo_session
    ADD CONSTRAINT rooroo_session_pkey PRIMARY KEY (connection_id);

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT status_history_pkey PRIMARY KEY (history_id);

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT uq_call_attempt UNIQUE (txn_id, call_type, attempt_no);

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT uq_txn_channel_provider_txn UNIQUE (channel_code, provider_txn_id);

ALTER TABLE ONLY stp.withdrawal_rooroo_call
    ADD CONSTRAINT uq_withdrawal_call UNIQUE (withdrawal_id, attempt_no, endpoint);

ALTER TABLE ONLY stp.withdrawal_entry_lock
    ADD CONSTRAINT withdrawal_entry_lock_pkey PRIMARY KEY (customer_id);

ALTER TABLE ONLY stp.withdrawal_rooroo_call
    ADD CONSTRAINT withdrawal_rooroo_call_pkey PRIMARY KEY (call_id);

ALTER TABLE ONLY stp.withdrawal_status_history
    ADD CONSTRAINT withdrawal_status_history_pkey PRIMARY KEY (history_id);

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_pkey PRIMARY KEY (withdrawal_id);

ALTER TABLE ONLY stp.zai_credential
    ADD CONSTRAINT zai_credential_pkey PRIMARY KEY (credential_id);

ALTER TABLE ONLY stp.zai_customer_link
    ADD CONSTRAINT zai_customer_link_pkey PRIMARY KEY (link_id);

CREATE INDEX ix_attempt_approved_by ON stp.customer_match_attempt USING btree (approved_by) WHERE (approved_by IS NOT NULL);

CREATE INDEX ix_attempt_customer ON stp.customer_match_attempt USING btree (customer_id) WHERE (customer_id IS NOT NULL);

CREATE INDEX ix_attempt_entry ON stp.customer_match_attempt USING btree (whitelist_entry_id, customer_id) WHERE (whitelist_entry_id IS NOT NULL);

CREATE INDEX ix_attempt_matched_by ON stp.customer_match_attempt USING btree (matched_by, created_at);

CREATE INDEX ix_attempt_txn ON stp.customer_match_attempt USING btree (txn_id, attempt_id);

CREATE INDEX ix_call_requested_by ON stp.rooroo_call_log USING btree (requested_by, called_at);

CREATE INDEX ix_call_result ON stp.rooroo_call_log USING btree (result, called_at);

CREATE INDEX ix_candidate_entry ON stp.customer_match_candidate USING btree (whitelist_entry_id, customer_id);

CREATE INDEX ix_entry_lock_held_by ON stp.withdrawal_entry_lock USING btree (held_by);

CREATE INDEX ix_history_changed_by ON stp.status_history USING btree (changed_by, changed_at);

CREATE INDEX ix_history_event_created ON stp.history_event USING btree (created_date DESC);

CREATE INDEX ix_history_event_currency ON stp.history_event USING btree (currency);

CREATE INDEX ix_history_event_external ON stp.history_event USING btree (external_transaction_id);

CREATE INDEX ix_history_event_ledger ON stp.history_event USING btree (ledger_cpty_org, ledger_cpty_account);

CREATE INDEX ix_history_txn ON stp.status_history USING btree (txn_id, changed_at);

CREATE INDEX ix_ledger_balance_record ON stp.ledger_balance USING btree (source_record_id);

CREATE INDEX ix_match_approval ON stp.deposit_match USING btree (approval_request_id) WHERE (approval_request_id IS NOT NULL);

CREATE INDEX ix_match_approved_by ON stp.deposit_match USING btree (approved_by) WHERE (approved_by IS NOT NULL);

CREATE INDEX ix_match_by ON stp.deposit_match USING btree (matched_by, created_at);

CREATE INDEX ix_match_record ON stp.deposit_match USING btree (rooroo_record_id);

CREATE INDEX ix_match_txn ON stp.deposit_match USING btree (txn_id, created_at);

CREATE INDEX ix_rooroo_record_extref ON stp.rooroo_record USING btree (external_ref) WHERE (external_ref IS NOT NULL);

CREATE INDEX ix_rooroo_record_ledger ON stp.rooroo_record USING btree (ledger_provider, ledger_cpty_org, ledger_cpty_account, received_at);

CREATE INDEX ix_txn_channel_rail ON stp.deposit_transaction USING btree (channel_code, rail);

CREATE INDEX ix_txn_crypto_hash_ci ON stp.deposit_transaction USING btree (network, lower(tx_hash)) WHERE (rail = 'CRYPTO'::text);

CREATE INDEX ix_txn_customer ON stp.deposit_transaction USING btree (customer_id, created_at);

CREATE INDEX ix_txn_provider_txn_id ON stp.deposit_transaction USING btree (provider_txn_id);

CREATE INDEX ix_txn_retry_due ON stp.deposit_transaction USING btree (next_retry_at) WHERE ((status = 'PROCESSING'::text) AND (next_retry_at IS NOT NULL));

CREATE INDEX ix_txn_sender_account ON stp.deposit_transaction USING btree (sender_institution_code, sender_account_number) WHERE (sender_institution_code IS NOT NULL);

CREATE INDEX ix_txn_stale_claim ON stp.deposit_transaction USING btree (claimed_at) WHERE (status = 'PROCESSING'::text);

CREATE INDEX ix_txn_status_created ON stp.deposit_transaction USING btree (status, created_at);

CREATE INDEX ix_txn_tx_hash ON stp.deposit_transaction USING btree (tx_hash) WHERE (tx_hash IS NOT NULL);

CREATE INDEX ix_txn_wc_reason ON stp.deposit_transaction USING btree (wc_reason, created_at) WHERE (status = 'WAITING_CONFIRM'::text);

CREATE INDEX ix_txn_whitelist_entry ON stp.deposit_transaction USING btree (whitelist_entry_id, customer_id);

CREATE INDEX ix_withdrawal_approval ON stp.withdrawal_transaction USING btree (approval_request_id) WHERE (approval_request_id IS NOT NULL);

CREATE INDEX ix_withdrawal_approved_by ON stp.withdrawal_transaction USING btree (approved_by) WHERE (approved_by IS NOT NULL);

CREATE INDEX ix_withdrawal_call_order ON stp.withdrawal_rooroo_call USING btree (withdrawal_id, call_id);

CREATE INDEX ix_withdrawal_call_result ON stp.withdrawal_rooroo_call USING btree (result, called_at);

CREATE INDEX ix_withdrawal_customer ON stp.withdrawal_transaction USING btree (customer_id, created_at DESC);

CREATE INDEX ix_withdrawal_entered_by ON stp.withdrawal_transaction USING btree (entered_by);

CREATE INDEX ix_withdrawal_history ON stp.withdrawal_status_history USING btree (withdrawal_id, changed_at);

CREATE INDEX ix_withdrawal_history_by ON stp.withdrawal_status_history USING btree (changed_by);

CREATE INDEX ix_withdrawal_reserving ON stp.withdrawal_transaction USING btree (customer_id, currency) WHERE (status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'NEEDS_REVIEW'::text]));

CREATE INDEX ix_withdrawal_resolved_by ON stp.withdrawal_transaction USING btree (resolved_by) WHERE (resolved_by IS NOT NULL);

CREATE INDEX ix_withdrawal_status ON stp.withdrawal_transaction USING btree (status, created_at DESC);

CREATE INDEX ix_zai_credential_created_by ON stp.zai_credential USING btree (created_by);

CREATE INDEX ix_zai_credential_enabled_by ON stp.zai_credential USING btree (enabled_by) WHERE (enabled_by IS NOT NULL);

CREATE INDEX ix_zai_link_created_by ON stp.zai_customer_link USING btree (created_by);

CREATE UNIQUE INDEX ux_attempt_request ON stp.customer_match_attempt USING btree (approval_request_id) WHERE (approval_request_id IS NOT NULL);

CREATE UNIQUE INDEX ux_call_success ON stp.rooroo_call_log USING btree (txn_id, call_type) WHERE ((result = 'SUCCESS'::text) AND (call_type = ANY (ARRAY['CREATE_DEPOSIT'::text, 'CONFIRM_DEPOSIT'::text])));

CREATE UNIQUE INDEX ux_entry_lock_token ON stp.withdrawal_entry_lock USING btree (session_token);

CREATE UNIQUE INDEX ux_match_record_matched ON stp.deposit_match USING btree (rooroo_record_id) WHERE (match_status = 'MATCHED'::text);

CREATE UNIQUE INDEX ux_match_request ON stp.deposit_match USING btree (approval_request_id) WHERE ((approval_request_id IS NOT NULL) AND (match_status = 'MATCHED'::text));

CREATE UNIQUE INDEX ux_match_txn_matched ON stp.deposit_match USING btree (txn_id) WHERE (match_status = 'MATCHED'::text);

CREATE UNIQUE INDEX ux_txn_manual_txn_id_ci ON stp.deposit_transaction USING btree (upper(provider_txn_id)) WHERE (channel_code = 'MANUAL'::text);

CREATE UNIQUE INDEX ux_withdrawal_external_id ON stp.withdrawal_transaction USING btree (lower(external_transaction_id));

CREATE UNIQUE INDEX ux_withdrawal_idempotency ON stp.withdrawal_transaction USING btree (idempotency_key);

CREATE UNIQUE INDEX ux_zai_credential_name ON stp.zai_credential USING btree (lower(name));

CREATE UNIQUE INDEX ux_zai_credential_one_enabled ON stp.zai_credential USING btree ((true)) WHERE enabled;

CREATE UNIQUE INDEX ux_zai_link_customer ON stp.zai_customer_link USING btree (customer_id, environment);

CREATE UNIQUE INDEX ux_zai_link_user ON stp.zai_customer_link USING btree (environment, zai_user_id);

CREATE UNIQUE INDEX ux_zai_link_wallet ON stp.zai_customer_link USING btree (environment, wallet_account_id) WHERE (wallet_account_id IS NOT NULL);

CREATE TRIGGER trg_attempt_append_only BEFORE DELETE OR UPDATE ON stp.customer_match_attempt FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_attempt_approval BEFORE INSERT ON stp.customer_match_attempt FOR EACH ROW WHEN ((new.method = 'MANUAL'::text)) EXECUTE FUNCTION stp.check_attempt_approval();

CREATE TRIGGER trg_attempt_no_truncate BEFORE TRUNCATE ON stp.customer_match_attempt FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE CONSTRAINT TRIGGER trg_audit_manual_attempt AFTER INSERT ON stp.customer_match_attempt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.method = 'MANUAL'::text)) EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_manual_match AFTER INSERT ON stp.deposit_match DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.match_method = 'MANUAL'::text)) EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_rooroo_connection AFTER INSERT OR DELETE OR UPDATE ON stp.rooroo_connection DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_zai_credential AFTER INSERT OR DELETE OR UPDATE ON stp.zai_credential DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE CONSTRAINT TRIGGER trg_audit_zai_customer_link AFTER INSERT OR DELETE OR UPDATE ON stp.zai_customer_link DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE TRIGGER trg_call_log_append_only BEFORE DELETE OR UPDATE ON stp.rooroo_call_log FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_call_log_no_truncate BEFORE TRUNCATE ON stp.rooroo_call_log FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_candidate_append_only BEFORE DELETE OR UPDATE ON stp.customer_match_candidate FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_candidate_no_truncate BEFORE TRUNCATE ON stp.customer_match_candidate FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_channel_source_touch BEFORE UPDATE ON stp.channel_source FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_channel_touch BEFORE UPDATE ON stp.channel FOR EACH ROW EXECUTE FUNCTION stp.touch_row();

CREATE TRIGGER trg_history_append_only BEFORE DELETE OR UPDATE ON stp.status_history FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_history_no_truncate BEFORE TRUNCATE ON stp.status_history FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_match_append_only BEFORE DELETE OR UPDATE ON stp.deposit_match FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_match_approval BEFORE INSERT ON stp.deposit_match FOR EACH ROW EXECUTE FUNCTION stp.check_match_approval();

CREATE TRIGGER trg_match_check BEFORE INSERT ON stp.deposit_match FOR EACH ROW EXECUTE FUNCTION stp.check_match();

CREATE TRIGGER trg_match_no_truncate BEFORE TRUNCATE ON stp.deposit_match FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_rooroo_record_append_only BEFORE DELETE OR UPDATE ON stp.rooroo_record FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_rooroo_record_no_truncate BEFORE TRUNCATE ON stp.rooroo_record FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_txn_assign_approval BEFORE UPDATE OF customer_id ON stp.deposit_transaction FOR EACH ROW WHEN (((old.status = 'WAITING_CONFIRM'::text) AND (new.customer_id IS DISTINCT FROM old.customer_id))) EXECUTE FUNCTION stp.require_assign_approval();

CREATE CONSTRAINT TRIGGER trg_txn_customer_copy AFTER INSERT OR UPDATE OF customer_id, whitelist_entry_id ON stp.deposit_transaction DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stp.check_txn_customer_copy();

CREATE CONSTRAINT TRIGGER trg_txn_done_has_match AFTER INSERT OR UPDATE OF status, amount, currency, customer_id ON stp.deposit_transaction DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stp.check_done_has_match();

CREATE TRIGGER trg_txn_guard_final BEFORE UPDATE ON stp.deposit_transaction FOR EACH ROW EXECUTE FUNCTION stp.guard_final();

CREATE TRIGGER trg_txn_manual_crypto_hash BEFORE INSERT ON stp.deposit_transaction FOR EACH ROW WHEN (((new.channel_code = 'MANUAL'::text) AND (new.rail = 'CRYPTO'::text))) EXECUTE FUNCTION stp.check_manual_crypto_hash();

CREATE TRIGGER trg_txn_normalise_sender BEFORE INSERT ON stp.deposit_transaction FOR EACH ROW EXECUTE FUNCTION stp.deposit_normalise_sender();

CREATE CONSTRAINT TRIGGER trg_txn_raw_message_converted AFTER INSERT ON stp.deposit_transaction DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION raw.check_converted_matches_deposit();

CREATE TRIGGER trg_txn_sender_frozen BEFORE UPDATE OF sender_institution_code, sender_account_number ON stp.deposit_transaction FOR EACH ROW EXECUTE FUNCTION stp.deposit_sender_frozen();

CREATE TRIGGER trg_withdrawal_call_append_only BEFORE DELETE OR UPDATE ON stp.withdrawal_rooroo_call FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_withdrawal_call_no_truncate BEFORE TRUNCATE ON stp.withdrawal_rooroo_call FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_withdrawal_check_insert BEFORE INSERT ON stp.withdrawal_transaction FOR EACH ROW EXECUTE FUNCTION stp.withdrawal_check_insert();

CREATE TRIGGER trg_withdrawal_guard BEFORE UPDATE ON stp.withdrawal_transaction FOR EACH ROW EXECUTE FUNCTION stp.withdrawal_guard();

CREATE TRIGGER trg_withdrawal_history_append_only BEFORE DELETE OR UPDATE ON stp.withdrawal_status_history FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_withdrawal_history_no_truncate BEFORE TRUNCATE ON stp.withdrawal_status_history FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_zai_credential_guard BEFORE UPDATE ON stp.zai_credential FOR EACH ROW EXECUTE FUNCTION stp.zai_credential_guard();

CREATE TRIGGER trg_zai_credential_no_truncate BEFORE TRUNCATE ON stp.zai_credential FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE TRIGGER trg_zai_customer_link_guard BEFORE UPDATE ON stp.zai_customer_link FOR EACH ROW EXECUTE FUNCTION stp.zai_customer_link_guard();

CREATE TRIGGER trg_zai_customer_link_no_truncate BEFORE TRUNCATE ON stp.zai_customer_link FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();


-- ======================================================================================
-- schema risk：主键、唯一约束、检查约束、索引、触发器
-- ======================================================================================

ALTER TABLE ONLY risk.completion_ack_inbox
    ADD CONSTRAINT completion_ack_inbox_pkey PRIMARY KEY (inbox_id);

ALTER TABLE ONLY risk.completion_report
    ADD CONSTRAINT completion_report_deposit_txn_id_key UNIQUE (deposit_txn_id);

ALTER TABLE ONLY risk.completion_report
    ADD CONSTRAINT completion_report_pkey PRIMARY KEY (report_id);

ALTER TABLE ONLY risk.completion_report
    ADD CONSTRAINT completion_report_request_no_key UNIQUE (request_no);

ALTER TABLE ONLY risk.completion_report
    ADD CONSTRAINT completion_report_withdrawal_id_key UNIQUE (withdrawal_id);

ALTER TABLE ONLY risk.dict_decision_source
    ADD CONSTRAINT dict_decision_source_pkey PRIMARY KEY (code);

ALTER TABLE ONLY risk.dict_inbox_result
    ADD CONSTRAINT dict_inbox_result_pkey PRIMARY KEY (code);

ALTER TABLE ONLY risk.dict_risk_status
    ADD CONSTRAINT dict_risk_status_pkey PRIMARY KEY (code);

ALTER TABLE ONLY risk.review_decision_inbox
    ADD CONSTRAINT review_decision_inbox_pkey PRIMARY KEY (inbox_id);

ALTER TABLE ONLY risk.risk_policy
    ADD CONSTRAINT risk_policy_pkey PRIMARY KEY (policy_id);

ALTER TABLE ONLY risk.risk_review
    ADD CONSTRAINT risk_review_pkey PRIMARY KEY (review_id);

ALTER TABLE ONLY risk.risk_review
    ADD CONSTRAINT risk_review_request_no_key UNIQUE (request_no);

ALTER TABLE ONLY risk.completion_ack_inbox
    ADD CONSTRAINT uq_ack_inbox_event UNIQUE (request_no, vendor_event_id);

ALTER TABLE ONLY risk.review_decision_inbox
    ADD CONSTRAINT uq_decision_inbox_event UNIQUE (request_no, vendor_event_id);

CREATE INDEX ix_ack_inbox_pending ON risk.completion_ack_inbox USING btree (inbox_id) WHERE (processing_state = 'PENDING'::text);

CREATE INDEX ix_ack_inbox_report ON risk.completion_ack_inbox USING btree (report_id) WHERE (report_id IS NOT NULL);

CREATE INDEX ix_decision_inbox_pending ON risk.review_decision_inbox USING btree (inbox_id) WHERE (processing_state = 'PENDING'::text);

CREATE INDEX ix_decision_inbox_review ON risk.review_decision_inbox USING btree (review_id) WHERE (review_id IS NOT NULL);

CREATE INDEX ix_report_pending ON risk.completion_report USING btree (created_at) WHERE (ack_state = 'PENDING'::text);

CREATE INDEX ix_report_review ON risk.completion_report USING btree (review_id);

CREATE INDEX ix_review_deposit ON risk.risk_review USING btree (deposit_txn_id, created_at) WHERE (deposit_txn_id IS NOT NULL);

CREATE INDEX ix_review_expiry ON risk.risk_review USING btree (expires_at) WHERE (status = 'SENT'::text);

CREATE INDEX ix_review_previous ON risk.risk_review USING btree (previous_review_id) WHERE (previous_review_id IS NOT NULL);

CREATE INDEX ix_review_withdrawal ON risk.risk_review USING btree (withdrawal_id, created_at) WHERE (withdrawal_id IS NOT NULL);

CREATE UNIQUE INDEX ux_review_active_deposit ON risk.risk_review USING btree (deposit_txn_id) WHERE ((status = ANY (ARRAY['SENT'::text, 'APPROVED'::text])) AND (deposit_txn_id IS NOT NULL));

CREATE UNIQUE INDEX ux_review_active_withdrawal ON risk.risk_review USING btree (withdrawal_id) WHERE ((status = ANY (ARRAY['SENT'::text, 'APPROVED'::text])) AND (withdrawal_id IS NOT NULL));

CREATE TRIGGER trg_ack_inbox_guard BEFORE DELETE OR UPDATE ON risk.completion_ack_inbox FOR EACH ROW EXECUTE FUNCTION risk.ack_inbox_guard();

CREATE TRIGGER trg_ack_inbox_no_truncate BEFORE TRUNCATE ON risk.completion_ack_inbox FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

CREATE CONSTRAINT TRIGGER trg_audit_risk_policy AFTER INSERT OR DELETE OR UPDATE ON risk.risk_policy DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

CREATE TRIGGER trg_decision_inbox_guard BEFORE DELETE OR UPDATE ON risk.review_decision_inbox FOR EACH ROW EXECUTE FUNCTION risk.decision_inbox_guard();

CREATE TRIGGER trg_decision_inbox_no_truncate BEFORE TRUNCATE ON risk.review_decision_inbox FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

CREATE TRIGGER trg_report_guard BEFORE DELETE OR UPDATE ON risk.completion_report FOR EACH ROW EXECUTE FUNCTION risk.report_guard();

CREATE TRIGGER trg_report_no_truncate BEFORE TRUNCATE ON risk.completion_report FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

CREATE TRIGGER trg_review_guard BEFORE DELETE OR UPDATE ON risk.risk_review FOR EACH ROW EXECUTE FUNCTION risk.review_guard();

CREATE TRIGGER trg_review_no_truncate BEFORE TRUNCATE ON risk.risk_review FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();

CREATE TRIGGER trg_risk_policy_no_delete BEFORE DELETE ON risk.risk_policy FOR EACH ROW EXECUTE FUNCTION risk.forbid_change();

CREATE TRIGGER trg_risk_policy_no_truncate BEFORE TRUNCATE ON risk.risk_policy FOR EACH STATEMENT EXECUTE FUNCTION risk.forbid_change();


-- ======================================================================================
-- 外键（含跨 schema 引用）
-- ======================================================================================

-- audit
ALTER TABLE ONLY audit.dict_event_type
    ADD CONSTRAINT dict_event_type_category_fkey FOREIGN KEY (category) REFERENCES audit.dict_event_category(code) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT event_log_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT event_log_approval_request_id_fkey FOREIGN KEY (approval_request_id) REFERENCES iam.approval_request(request_id) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT event_log_outcome_fkey FOREIGN KEY (outcome) REFERENCES audit.dict_outcome(code) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT event_log_session_id_fkey FOREIGN KEY (session_id) REFERENCES iam.session(session_id) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.chain_anchor
    ADD CONSTRAINT fk_anchor_event FOREIGN KEY (last_event_id, last_row_hash) REFERENCES audit.event_log(event_id, row_hash) ON DELETE RESTRICT;

ALTER TABLE ONLY audit.event_log
    ADD CONSTRAINT fk_event_type_category FOREIGN KEY (event_type, category) REFERENCES audit.dict_event_type(code, category) ON DELETE RESTRICT;

-- iam
ALTER TABLE ONLY iam.approval_policy
    ADD CONSTRAINT approval_policy_mode_fkey FOREIGN KEY (mode) REFERENCES iam.dict_approval_mode(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_policy
    ADD CONSTRAINT approval_policy_request_type_fkey FOREIGN KEY (request_type) REFERENCES iam.dict_request_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_policy
    ADD CONSTRAINT approval_policy_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_request_type_fkey FOREIGN KEY (request_type) REFERENCES iam.dict_request_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_role_id_fkey FOREIGN KEY (role_id) REFERENCES iam.role(role_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_status_fkey FOREIGN KEY (status) REFERENCES iam.dict_request_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT approval_request_txn_id_fkey FOREIGN KEY (txn_id) REFERENCES stp.deposit_transaction(txn_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.dict_request_type
    ADD CONSTRAINT dict_request_type_approve_permission_fkey FOREIGN KEY (approve_permission) REFERENCES iam.permission(permission_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.dict_request_type
    ADD CONSTRAINT dict_request_type_maker_permission_fkey FOREIGN KEY (maker_permission) REFERENCES iam.permission(permission_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.local_credential
    ADD CONSTRAINT fk_local_human FOREIGN KEY (user_id, user_type) REFERENCES iam.user_account(user_id, user_type) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.approval_request
    ADD CONSTRAINT fk_request_entry FOREIGN KEY (entry_id, customer_id) REFERENCES customer.whitelist_entry(entry_id, customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT fk_session_human FOREIGN KEY (user_id, user_type) REFERENCES iam.user_account(user_id, user_type) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.sso_identity
    ADD CONSTRAINT fk_sso_human FOREIGN KEY (user_id, user_type) REFERENCES iam.user_account(user_id, user_type) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_role
    ADD CONSTRAINT fk_user_role_human FOREIGN KEY (user_id, user_type) REFERENCES iam.user_account(user_id, user_type) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.ip_allowlist
    ADD CONSTRAINT ip_allowlist_created_by_fkey FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.ip_allowlist
    ADD CONSTRAINT ip_allowlist_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.permission
    ADD CONSTRAINT permission_perm_group_fkey FOREIGN KEY (perm_group) REFERENCES iam.dict_permission_group(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.role
    ADD CONSTRAINT role_created_by_fkey FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.role_permission
    ADD CONSTRAINT role_permission_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.role_permission
    ADD CONSTRAINT role_permission_permission_code_fkey FOREIGN KEY (permission_code) REFERENCES iam.permission(permission_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.role_permission
    ADD CONSTRAINT role_permission_role_id_fkey FOREIGN KEY (role_id) REFERENCES iam.role(role_id) ON DELETE CASCADE;

ALTER TABLE ONLY iam.role
    ADD CONSTRAINT role_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT secret_registry_channel_code_fkey FOREIGN KEY (channel_code) REFERENCES stp.channel(channel_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT secret_registry_kind_fkey FOREIGN KEY (kind) REFERENCES iam.dict_secret_kind(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT secret_registry_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.secret_registry
    ADD CONSTRAINT secret_registry_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.security_policy
    ADD CONSTRAINT security_policy_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT session_auth_method_fkey FOREIGN KEY (auth_method) REFERENCES iam.dict_auth_method(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT session_end_reason_fkey FOREIGN KEY (end_reason) REFERENCES iam.dict_session_end_reason(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT session_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.session
    ADD CONSTRAINT session_sso_provider_fkey FOREIGN KEY (sso_provider) REFERENCES iam.sso_provider(provider_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.sso_identity
    ADD CONSTRAINT sso_identity_linked_by_fkey FOREIGN KEY (linked_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.sso_identity
    ADD CONSTRAINT sso_identity_provider_code_fkey FOREIGN KEY (provider_code) REFERENCES iam.sso_provider(provider_code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.sso_provider
    ADD CONSTRAINT sso_provider_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT user_account_created_by_fkey FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT user_account_status_fkey FOREIGN KEY (status) REFERENCES iam.dict_user_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT user_account_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_account
    ADD CONSTRAINT user_account_user_type_fkey FOREIGN KEY (user_type) REFERENCES iam.dict_user_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_role
    ADD CONSTRAINT user_role_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY iam.user_role
    ADD CONSTRAINT user_role_role_id_fkey FOREIGN KEY (role_id) REFERENCES iam.role(role_id) ON DELETE RESTRICT;

-- customer
ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT change_log_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT change_log_operation_fkey FOREIGN KEY (operation) REFERENCES customer.dict_operation_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.customer
    ADD CONSTRAINT customer_status_fkey FOREIGN KEY (status) REFERENCES customer.dict_customer_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT fk_change_log_approved_by FOREIGN KEY (approved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT fk_change_log_entry FOREIGN KEY (entry_id, customer_id) REFERENCES customer.whitelist_entry(entry_id, customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT fk_change_log_operator FOREIGN KEY (operator_id) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT fk_change_log_request FOREIGN KEY (approval_request_id) REFERENCES iam.approval_request(request_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.change_log
    ADD CONSTRAINT fk_change_log_request_people FOREIGN KEY (approval_request_id, operator_id, approved_by) REFERENCES iam.approval_request(request_id, requested_by, decided_by) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.customer
    ADD CONSTRAINT fk_customer_created_by FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.customer
    ADD CONSTRAINT fk_customer_updated_by FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT fk_whitelist_created_by FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT fk_whitelist_updated_by FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT whitelist_entry_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT whitelist_entry_entry_type_fkey FOREIGN KEY (entry_type) REFERENCES customer.dict_entry_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY customer.whitelist_entry
    ADD CONSTRAINT whitelist_entry_status_fkey FOREIGN KEY (status) REFERENCES customer.dict_entry_status(code) ON DELETE RESTRICT;

-- raw
ALTER TABLE ONLY raw.adaptor_error
    ADD CONSTRAINT adaptor_error_raw_message_id_fkey FOREIGN KEY (raw_message_id) REFERENCES raw.raw_message(raw_message_id) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.adaptor_error
    ADD CONSTRAINT adaptor_error_resolution_fkey FOREIGN KEY (resolution) REFERENCES raw.dict_error_resolution(code) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.adaptor_error
    ADD CONSTRAINT fk_adaptor_error_resolved_by FOREIGN KEY (resolved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT fk_raw_entered_by FOREIGN KEY (entered_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT fk_raw_message_source FOREIGN KEY (channel_code, source_address) REFERENCES stp.channel_source(channel_code, source_address) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT raw_message_adaptor_result_fkey FOREIGN KEY (adaptor_result) REFERENCES raw.dict_adaptor_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY raw.raw_message
    ADD CONSTRAINT raw_message_channel_code_fkey FOREIGN KEY (channel_code) REFERENCES stp.channel(channel_code) ON DELETE RESTRICT;

-- stp
ALTER TABLE ONLY stp.channel_rail
    ADD CONSTRAINT channel_rail_channel_code_fkey FOREIGN KEY (channel_code) REFERENCES stp.channel(channel_code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.channel_rail
    ADD CONSTRAINT channel_rail_rail_fkey FOREIGN KEY (rail) REFERENCES stp.dict_rail(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.channel_source
    ADD CONSTRAINT channel_source_channel_code_fkey FOREIGN KEY (channel_code) REFERENCES stp.channel(channel_code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.channel_source
    ADD CONSTRAINT channel_source_status_fkey FOREIGN KEY (status) REFERENCES stp.dict_channel_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.channel
    ADD CONSTRAINT channel_status_fkey FOREIGN KEY (status) REFERENCES stp.dict_channel_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT customer_match_attempt_method_fkey FOREIGN KEY (method) REFERENCES stp.dict_customer_match_method(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT customer_match_attempt_result_fkey FOREIGN KEY (result) REFERENCES stp.dict_customer_match_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT customer_match_attempt_txn_id_fkey FOREIGN KEY (txn_id) REFERENCES stp.deposit_transaction(txn_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_candidate
    ADD CONSTRAINT customer_match_candidate_attempt_id_fkey FOREIGN KEY (attempt_id) REFERENCES stp.customer_match_attempt(attempt_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT deposit_match_match_method_fkey FOREIGN KEY (match_method) REFERENCES stp.dict_match_method(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT deposit_match_match_status_fkey FOREIGN KEY (match_status) REFERENCES stp.dict_match_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT deposit_match_rooroo_record_id_fkey FOREIGN KEY (rooroo_record_id) REFERENCES stp.rooroo_record(rooroo_record_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT deposit_match_txn_id_fkey FOREIGN KEY (txn_id) REFERENCES stp.deposit_transaction(txn_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT deposit_transaction_status_fkey FOREIGN KEY (status) REFERENCES stp.dict_txn_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT deposit_transaction_wc_reason_fkey FOREIGN KEY (wc_reason) REFERENCES stp.dict_wc_reason(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT fk_attempt_approved_by FOREIGN KEY (approved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT fk_attempt_customer FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT fk_attempt_entry_customer FOREIGN KEY (whitelist_entry_id, customer_id) REFERENCES customer.whitelist_entry(entry_id, customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT fk_attempt_matched_by FOREIGN KEY (matched_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_attempt
    ADD CONSTRAINT fk_attempt_request_people FOREIGN KEY (approval_request_id, matched_by, approved_by) REFERENCES iam.approval_request(request_id, requested_by, decided_by) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT fk_call_requested_by FOREIGN KEY (requested_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.customer_match_candidate
    ADD CONSTRAINT fk_candidate_entry_customer FOREIGN KEY (whitelist_entry_id, customer_id) REFERENCES customer.whitelist_entry(entry_id, customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT fk_history_changed_by FOREIGN KEY (changed_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT fk_match_approved_by FOREIGN KEY (approved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT fk_match_matched_by FOREIGN KEY (matched_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT fk_match_request FOREIGN KEY (approval_request_id) REFERENCES iam.approval_request(request_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_match
    ADD CONSTRAINT fk_match_request_people FOREIGN KEY (approval_request_id, matched_by, approved_by) REFERENCES iam.approval_request(request_id, requested_by, decided_by) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT fk_txn_channel_rail FOREIGN KEY (channel_code, rail) REFERENCES stp.channel_rail(channel_code, rail) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT fk_txn_customer FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT fk_txn_entry_customer FOREIGN KEY (whitelist_entry_id, customer_id) REFERENCES customer.whitelist_entry(entry_id, customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.deposit_transaction
    ADD CONSTRAINT fk_txn_raw_channel FOREIGN KEY (raw_message_id, channel_code) REFERENCES raw.raw_message(raw_message_id, channel_code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.ledger_balance
    ADD CONSTRAINT ledger_balance_source_record_id_fkey FOREIGN KEY (source_record_id) REFERENCES stp.rooroo_record(rooroo_record_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT rooroo_call_log_call_type_fkey FOREIGN KEY (call_type) REFERENCES stp.dict_call_type(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT rooroo_call_log_result_fkey FOREIGN KEY (result) REFERENCES stp.dict_call_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_call_log
    ADD CONSTRAINT rooroo_call_log_txn_id_fkey FOREIGN KEY (txn_id) REFERENCES stp.deposit_transaction(txn_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_connection
    ADD CONSTRAINT rooroo_connection_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_record
    ADD CONSTRAINT rooroo_record_call_id_fkey FOREIGN KEY (call_id) REFERENCES stp.rooroo_call_log(call_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_record
    ADD CONSTRAINT rooroo_record_source_fkey FOREIGN KEY (source) REFERENCES stp.dict_rooroo_source(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.rooroo_session
    ADD CONSTRAINT rooroo_session_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES stp.rooroo_connection(connection_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT status_history_from_status_fkey FOREIGN KEY (from_status) REFERENCES stp.dict_txn_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT status_history_to_status_fkey FOREIGN KEY (to_status) REFERENCES stp.dict_txn_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT status_history_txn_id_fkey FOREIGN KEY (txn_id) REFERENCES stp.deposit_transaction(txn_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.status_history
    ADD CONSTRAINT status_history_wc_reason_fkey FOREIGN KEY (wc_reason) REFERENCES stp.dict_wc_reason(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_entry_lock
    ADD CONSTRAINT withdrawal_entry_lock_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE CASCADE;

ALTER TABLE ONLY stp.withdrawal_entry_lock
    ADD CONSTRAINT withdrawal_entry_lock_held_by_fkey FOREIGN KEY (held_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_rooroo_call
    ADD CONSTRAINT withdrawal_rooroo_call_result_fkey FOREIGN KEY (result) REFERENCES stp.dict_call_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_rooroo_call
    ADD CONSTRAINT withdrawal_rooroo_call_withdrawal_id_fkey FOREIGN KEY (withdrawal_id) REFERENCES stp.withdrawal_transaction(withdrawal_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_status_history
    ADD CONSTRAINT withdrawal_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_status_history
    ADD CONSTRAINT withdrawal_status_history_from_status_fkey FOREIGN KEY (from_status) REFERENCES stp.dict_withdrawal_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_status_history
    ADD CONSTRAINT withdrawal_status_history_to_status_fkey FOREIGN KEY (to_status) REFERENCES stp.dict_withdrawal_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_status_history
    ADD CONSTRAINT withdrawal_status_history_withdrawal_id_fkey FOREIGN KEY (withdrawal_id) REFERENCES stp.withdrawal_transaction(withdrawal_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_approval_request_id_fkey FOREIGN KEY (approval_request_id) REFERENCES iam.approval_request(request_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_entered_by_fkey FOREIGN KEY (entered_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.withdrawal_transaction
    ADD CONSTRAINT withdrawal_transaction_status_fkey FOREIGN KEY (status) REFERENCES stp.dict_withdrawal_status(code) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.zai_credential
    ADD CONSTRAINT zai_credential_created_by_fkey FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.zai_credential
    ADD CONSTRAINT zai_credential_enabled_by_fkey FOREIGN KEY (enabled_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.zai_customer_link
    ADD CONSTRAINT zai_customer_link_created_by_fkey FOREIGN KEY (created_by) REFERENCES iam.user_account(user_id) ON DELETE RESTRICT;

ALTER TABLE ONLY stp.zai_customer_link
    ADD CONSTRAINT zai_customer_link_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES customer.customer(customer_id) ON DELETE RESTRICT;

-- risk
ALTER TABLE ONLY risk.completion_ack_inbox
    ADD CONSTRAINT completion_ack_inbox_report_id_fkey FOREIGN KEY (report_id) REFERENCES risk.completion_report(report_id) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.completion_ack_inbox
    ADD CONSTRAINT completion_ack_inbox_result_fkey FOREIGN KEY (result) REFERENCES risk.dict_inbox_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.completion_report
    ADD CONSTRAINT completion_report_review_id_fkey FOREIGN KEY (review_id) REFERENCES risk.risk_review(review_id) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.review_decision_inbox
    ADD CONSTRAINT review_decision_inbox_result_fkey FOREIGN KEY (result) REFERENCES risk.dict_inbox_result(code) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.review_decision_inbox
    ADD CONSTRAINT review_decision_inbox_review_id_fkey FOREIGN KEY (review_id) REFERENCES risk.risk_review(review_id) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.risk_review
    ADD CONSTRAINT risk_review_decision_source_fkey FOREIGN KEY (decision_source) REFERENCES risk.dict_decision_source(code) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.risk_review
    ADD CONSTRAINT risk_review_previous_review_id_fkey FOREIGN KEY (previous_review_id) REFERENCES risk.risk_review(review_id) ON DELETE RESTRICT;

ALTER TABLE ONLY risk.risk_review
    ADD CONSTRAINT risk_review_status_fkey FOREIGN KEY (status) REFERENCES risk.dict_risk_status(code) ON DELETE RESTRICT;


-- ======================================================================================
-- 字典表数据（全部 dict_* 表；iam.permission 被 iam.dict_request_type 引用，一并列出）
-- 来源：db/migrations 依次执行后的最新数据（已含后续迁移对字典值的新增、改名、删除）
-- ======================================================================================

-- iam.dict_permission_group（7 行）
INSERT INTO iam.dict_permission_group (code, name, description, sort_order) VALUES
  ('DEPOSIT','Deposits','Deposit list, Waiting Confirm handling, manual confirm','1'),
  ('CUSTOMER','Customers','Customers and whitelist entries','2'),
  ('INBOUND','Inbound data','Raw messages, adaptor errors, channels','3'),
  ('ADMIN','Administration','Users, roles, security policy','4'),
  ('AUDIT','Audit','Audit log','5'),
  ('WITHDRAWAL','Withdrawals','Enter withdrawals by hand, approve them, resolve unconfirmed ones','6'),
  ('RISK','Risk review','See risk reviews, re-review, and release a timed-out review with a second person','7');

-- iam.permission（22 行）
INSERT INTO iam.permission (permission_code, perm_group, name, description, sort_order) VALUES
  ('DEPOSIT_VIEW','DEPOSIT','View deposits','List and open deposits, status history, RooRoo calls','1'),
  ('RISK_VIEW','RISK','View risk reviews','See risk reviews, completion reports and the risk settings','1'),
  ('WITHDRAWAL_ENTRY','WITHDRAWAL','Enter withdrawals','Enter a withdrawal by hand, take over or unlock a customer''s entry lock','1'),
  ('DEPOSIT_RESOLVE','DEPOSIT','Handle Waiting Confirm','Assign customer, query a RooRoo data ID, submit a manual confirm','2'),
  ('RISK_MANAGE','RISK','Manage risk review','Send a rejected or timed-out item for review again, and change the risk settings','2'),
  ('WITHDRAWAL_APPROVE','WITHDRAWAL','Approve withdrawals','Approve or reject a manual withdrawal entered by someone else','2'),
  ('DEPOSIT_APPROVE','DEPOSIT','Approve manual confirm','Approve or reject a manual confirm submitted by someone else','3'),
  ('RISK_OVERRIDE_REQUEST','RISK','Request a local release','Ask for a timed-out review to be released locally; a second person must approve','3'),
  ('WITHDRAWAL_RESOLVE','WITHDRAWAL','Resolve withdrawals','Close a withdrawal whose outcome was unknown: confirm debited or not debited','3'),
  ('DEPOSIT_MANUAL_ENTRY','DEPOSIT','Enter manual deposits','Add a fiat or crypto deposit by hand (MANUAL channel)','4'),
  ('RISK_OVERRIDE_APPROVE','RISK','Approve a local release','Approve a local release requested by someone else','4'),
  ('CUSTOMER_VIEW','CUSTOMER','View customers','List customers and whitelist entries (account/address masked)','10'),
  ('CUSTOMER_VIEW_FULL','CUSTOMER','View full whitelist data','See unmasked account numbers and addresses; every view is logged','11'),
  ('CUSTOMER_EDIT','CUSTOMER','Edit customers','Request customer and whitelist changes; disable takes effect at once','12'),
  ('CUSTOMER_APPROVE','CUSTOMER','Approve customer changes','Approve or reject customer and whitelist changes requested by someone else','13'),
  ('INBOUND_VIEW','INBOUND','View inbound data','View raw messages and adaptor errors','20'),
  ('INBOUND_RESOLVE','INBOUND','Resolve adaptor errors','Mark adaptor errors resolved or ignored','21'),
  ('CHANNEL_MANAGE','INBOUND','Manage channels','Enable/disable channels and source addresses','22'),
  ('USER_MANAGE','ADMIN','Manage users','Create, disable users; reset password/TOTP; assign roles; end sessions','30'),
  ('ROLE_MANAGE','ADMIN','Manage roles','Create and change roles and their permissions','31'),
  ('SECURITY_POLICY_MANAGE','ADMIN','Manage security policy','Change session timeouts, login lockout, IP allowlist, SSO settings','32'),
  ('AUDIT_VIEW','AUDIT','View audit log','Search and export the audit log; viewing is itself logged','40');

-- audit.dict_event_category（4 行）
INSERT INTO audit.dict_event_category (code, name, description, sort_order) VALUES
  ('AUTH','Login and access','Logins, logouts, failed logins, lockouts, session ends, access denied','1'),
  ('DATA_CHANGE','Data change','Every create/update/disable and approval decision, with before and after','2'),
  ('DATA_VIEW','Sensitive view','Opening unmasked whitelist data, raw messages, exports, audit searches','3'),
  ('SYSTEM','System and API','Webhooks received, RooRoo calls, matcher runs (summary; full bodies stay in raw/stp)','4');

-- audit.dict_event_type（48 行）
INSERT INTO audit.dict_event_type (code, category, name, description, human_only, sort_order) VALUES
  ('LOGIN_SUCCEEDED','AUTH','Login succeeded','Session created','true','1'),
  ('LOGIN_FAILED','AUTH','Login failed','Wrong password, wrong TOTP code, unknown user or SSO error','true','2'),
  ('ACCOUNT_LOCKED','AUTH','Account locked','Too many failed logins','true','3'),
  ('LOGOUT','AUTH','Logout','User logged out','true','4'),
  ('SESSION_ENDED','AUTH','Session ended','Timeout, replaced, revoked; reason in detail','true','5'),
  ('ACCESS_DENIED','AUTH','Access denied','Request refused: missing permission, IP not allowed, etc.','true','6'),
  ('PASSWORD_CHANGED','AUTH','Password changed','User changed their own password','true','7'),
  ('TOTP_ENROLLED','AUTH','TOTP enrolled','User set up their authenticator app','true','8'),
  ('RECORD_CREATED','DATA_CHANGE','Record created','A row was created; after_data holds it','false','20'),
  ('RECORD_UPDATED','DATA_CHANGE','Record updated','A row was changed; before_data and after_data hold it','false','21'),
  ('RECORD_DISABLED','DATA_CHANGE','Record disabled','A customer, entry, user, channel or IP range was disabled','false','22'),
  ('RECORD_DELETED','DATA_CHANGE','Record deleted','A role permission, role grant or IP range was removed; before_data holds it','true','23'),
  ('APPROVAL_REQUESTED','DATA_CHANGE','Approval requested','A maker-checker request was submitted','true','24'),
  ('APPROVAL_APPROVED','DATA_CHANGE','Approval approved','A second person approved; the change was applied','true','25'),
  ('APPROVAL_REJECTED','DATA_CHANGE','Approval rejected','A second person rejected the request','true','26'),
  ('APPROVAL_CANCELLED','DATA_CHANGE','Approval cancelled','The requester withdrew the request','true','27'),
  ('APPROVAL_EXPIRED','DATA_CHANGE','Approval expired','Nobody decided before the expiry','false','28'),
  ('CREDENTIAL_RESET','DATA_CHANGE','Credential reset','An admin reset a user''s password or TOTP','true','29'),
  ('ROLE_GRANTED','DATA_CHANGE','Role granted','A role was given to a user','true','30'),
  ('ROLE_REVOKED','DATA_CHANGE','Role revoked','A role was taken from a user','true','31'),
  ('DEPOSIT_STATUS_SET','DATA_CHANGE','Deposit status set','An operator or the system changed a deposit status','false','32'),
  ('SECRET_ROTATED','DATA_CHANGE','Secret rotated','A third-party credential got a new version in the secret manager; never the value','false','33'),
  ('DEPOSIT_MANUAL_ENTERED','DATA_CHANGE','Manual deposit entered','An operator entered a deposit in the console (MANUAL channel); after_data holds the form','true','34'),
  ('MAKER_CHECKER_SETTING_CHANGED','DATA_CHANGE','Approval setting changed','An admin switched an action between log only and dual approval','true','35'),
  ('SENSITIVE_VIEWED','DATA_VIEW','Sensitive data viewed','Unmasked whitelist data or a raw message was opened','true','40'),
  ('DATA_EXPORTED','DATA_VIEW','Data exported','A list was exported; filter and row count in detail','true','41'),
  ('WHITELIST_ACCOUNT_SHARED','DATA_CHANGE','Whitelist account shared','An operator confirmed a whitelist entry for an account another customer already uses; detail holds the other customers and the reason','true','41'),
  ('AUDIT_SEARCHED','DATA_VIEW','Audit log searched','Someone searched or exported the audit log','true','42'),
  ('WEBHOOK_RECEIVED','SYSTEM','Webhook received','A channel push was accepted, discarded as duplicate, or rejected','false','60'),
  ('WITHDRAWAL_ENTERED','DATA_CHANGE','Withdrawal entered','An operator entered a withdrawal in the console; after_data holds the entry and the balance check','true','60'),
  ('ROOROO_CALLED','SYSTEM','RooRoo API called','A RooRoo call was made; links to stp.rooroo_call_log','false','61'),
  ('WITHDRAWAL_ROOROO_CALLED','DATA_CHANGE','Withdrawal sent','The debit is about to be sent to RooRooEx; the external transaction id is fixed from here','false','61'),
  ('MATCH_RUN','SYSTEM','Matcher run','One matcher cycle: counts picked, matched, sent to Waiting Confirm','false','62'),
  ('WITHDRAWAL_DONE','DATA_CHANGE','Withdrawal done','RooRooEx confirmed the debit','false','62'),
  ('SYSTEM_ERROR','SYSTEM','System error','An unexpected error in a background job','false','63'),
  ('WITHDRAWAL_FAILED','DATA_CHANGE','Withdrawal failed','RooRooEx refused the debit, or it was never sent; nothing was debited','false','63'),
  ('WITHDRAWAL_NEEDS_REVIEW','DATA_CHANGE','Withdrawal needs review','The outcome of the debit is unknown or unconfirmed; it is not resent','false','64'),
  ('WITHDRAWAL_RESOLVED','DATA_CHANGE','Withdrawal resolved','An operator closed a withdrawal that needed review: confirmed debited or not debited','true','65'),
  ('WITHDRAWAL_LOCK_TAKEN_OVER','DATA_CHANGE','Entry lock taken over','An operator took over a customer''s withdrawal entry lock from another operator; detail names both','true','66'),
  ('WITHDRAWAL_LOCK_UNLOCKED','DATA_CHANGE','Entry lock unlocked','An operator removed a customer''s withdrawal entry lock','true','67'),
  ('RISK_POLICY_CHANGED','DATA_CHANGE','Risk policy changed','A control setting of the risk review changed; before_data and after_data hold it','true','70'),
  ('RISK_DECISION_APPLIED','DATA_CHANGE','Risk decision applied','A risk decision moved a deposit to Waiting Confirm or back to Processing','false','71'),
  ('RISK_OVERRIDE_APPROVED','DATA_CHANGE','Local release approved','Two people released a timed-out review locally; detail names the approval request','true','72'),
  ('RISK_RE_REVIEW_REQUESTED','DATA_CHANGE','Re-review requested','An operator sent a rejected or timed-out item for review again','true','73'),
  ('RISK_ACK_DISCREPANCY','DATA_CHANGE','Completion discrepancy','The risk party answered a completion report with a discrepancy; nothing was changed','false','74'),
  ('WITHDRAWAL_CANCELLED','DATA_CHANGE','Withdrawal cancelled','An operator cancelled a pending withdrawal that the risk review had rejected or timed out','true','75'),
  ('ZAI_CREDENTIAL_ENABLED','DATA_CHANGE','Zai credential switched on','An operator chose which Zai credential the system uses; detail names it and the one it replaced','true','80'),
  ('ZAI_CALLED','SYSTEM','Zai API called','A call was made to Zai (a credential check: a token request); detail says whether it worked, never a token or a secret','false','81');

-- audit.dict_outcome（3 行）
INSERT INTO audit.dict_outcome (code, name, description, sort_order) VALUES
  ('SUCCESS','Success','The action happened','1'),
  ('DENIED','Denied','Refused by authentication or authorization','2'),
  ('FAILED','Failed','Allowed but failed (validation, downstream error)','3');

-- customer.dict_customer_status（4 行）
INSERT INTO customer.dict_customer_status (code, name, description, sort_order) VALUES
  ('ACTIVE','Active','Deposits can be matched to this customer','1'),
  ('SUSPENDED','Suspended','Matches go to Waiting Confirm instead of RooRoo','2'),
  ('CLOSED','Closed','No longer a customer; kept for history','3'),
  ('DELETED','Deleted','Closed and past the retention time; removed from lists, kept for history','4');

-- customer.dict_entry_status（2 行）
INSERT INTO customer.dict_entry_status (code, name, description, sort_order) VALUES
  ('ACTIVE','Active','Used for matching','1'),
  ('DISABLED','Disabled','Not used for matching; kept for history','2');

-- customer.dict_entry_type（2 行）
INSERT INTO customer.dict_entry_type (code, name, description, sort_order) VALUES
  ('FIAT_ACCOUNT','Fiat account','Bank account in one of the formats in customer.account_scheme','1'),
  ('CRYPTO_ADDRESS','Crypto address','Wallet address + network, optional tag/memo','2');

-- customer.dict_operation_type（4 行）
INSERT INTO customer.dict_operation_type (code, name, description, sort_order) VALUES
  ('CREATE','Create','Record created in the console','1'),
  ('UPDATE','Update','One or more fields changed','2'),
  ('DISABLE','Disable','Status set to DISABLED / SUSPENDED / CLOSED','3'),
  ('ENABLE','Enable','Status set back to ACTIVE','4');

-- iam.dict_approval_mode（2 行）
INSERT INTO iam.dict_approval_mode (code, name, description, sort_order) VALUES
  ('LOG_ONLY','Log only','The change applies at once; it is recorded in change_log and the audit log','1'),
  ('DUAL_APPROVAL','Dual approval','The change applies only after a second person approves the request','2');

-- iam.dict_auth_method（2 行）
INSERT INTO iam.dict_auth_method (code, name, description, sort_order) VALUES
  ('SSO','Company SSO','OpenID Connect login through the company identity provider; MFA enforced there','1'),
  ('LOCAL','Local','Username + password + TOTP code, managed by the middleware','2');

-- iam.dict_request_status（5 行）
INSERT INTO iam.dict_request_status (code, name, description, is_final, sort_order) VALUES
  ('PENDING','Pending','Waiting for a second person','false','1'),
  ('APPROVED','Approved','Approved by a second person and applied','true','2'),
  ('REJECTED','Rejected','Rejected by a second person; nothing changed','true','3'),
  ('CANCELLED','Cancelled','Withdrawn by the requester; nothing changed','true','4'),
  ('EXPIRED','Expired','Not decided within the policy expiry; nothing changed','true','5');

-- iam.dict_request_type（13 行）
INSERT INTO iam.dict_request_type (code, name, description, maker_permission, approve_permission, sort_order) VALUES
  ('CUSTOMER_CREATE','New customer','Create a customer (sets the RooRoo user ID credits go to)','CUSTOMER_EDIT','CUSTOMER_APPROVE','1'),
  ('CUSTOMER_UPDATE','Change customer','Change customer name or RooRoo user ID, or re-enable','CUSTOMER_EDIT','CUSTOMER_APPROVE','2'),
  ('WHITELIST_CREATE','New whitelist entry','Add a bank account or wallet address to a customer','CUSTOMER_EDIT','CUSTOMER_APPROVE','3'),
  ('WHITELIST_UPDATE','Change whitelist','Change a whitelist entry, or re-enable a disabled one','CUSTOMER_EDIT','CUSTOMER_APPROVE','4'),
  ('DEPOSIT_ASSIGN_CUSTOMER','Assign customer','Set the customer of a deposit the matcher could not match','DEPOSIT_RESOLVE','DEPOSIT_APPROVE','5'),
  ('MANUAL_CONFIRM','Manual confirm','Link a Waiting Confirm deposit to a RooRoo record by its data ID','DEPOSIT_RESOLVE','DEPOSIT_APPROVE','6'),
  ('USER_CREATE','New user','Create a console user (and their login method)','USER_MANAGE','USER_MANAGE','7'),
  ('USER_REACTIVATE','Re-enable user','Set a disabled user back to active','USER_MANAGE','USER_MANAGE','8'),
  ('ROLE_GRANT','Grant role','Give a role to a user','USER_MANAGE','USER_MANAGE','9'),
  ('CREDENTIAL_RESET','Password Reset','Reset a user''s password or TOTP, or link an SSO identity','USER_MANAGE','USER_MANAGE','10'),
  ('MANUAL_ENTRY','Manual transaction','Enter a deposit by hand','DEPOSIT_MANUAL_ENTRY','DEPOSIT_APPROVE','11'),
  ('WITHDRAWAL_ENTRY','Manual withdrawal','Enter a withdrawal by hand; approving it stores the order and sends the debit to RooRooEx','WITHDRAWAL_ENTRY','WITHDRAWAL_APPROVE','12'),
  ('RISK_OVERRIDE','Local risk release','Release a timed-out risk review locally; approving it records the release, it moves no money by itself','RISK_OVERRIDE_REQUEST','RISK_OVERRIDE_APPROVE','13');

-- iam.dict_secret_kind（6 行）
INSERT INTO iam.dict_secret_kind (code, name, description, sort_order) VALUES
  ('WEBHOOK_SIGNING','Webhook signing secret','Shared HMAC secret or provider public key used to verify inbound pushes','1'),
  ('API_KEY','API key','Key or client secret we send when calling a provider (e.g. RooRoo)','2'),
  ('API_PRIVATE_KEY','API private key','Private key we sign requests with (e.g. Fireblocks API user)','3'),
  ('SSO_CLIENT','SSO client credential','Client secret or private key for the company identity provider','4'),
  ('ENCRYPTION_KEY','Encryption key','Password pepper, TOTP data key; held in the KMS, never exported','5'),
  ('DB_CREDENTIAL','Database credential','Login of the application or migration database role','6');

-- iam.dict_session_end_reason（7 行）
INSERT INTO iam.dict_session_end_reason (code, name, description, sort_order) VALUES
  ('LOGOUT','Logout','User logged out','1'),
  ('IDLE_TIMEOUT','Idle timeout','No activity for longer than the policy idle timeout','2'),
  ('ABSOLUTE_TIMEOUT','Absolute timeout','Session reached the policy maximum lifetime','3'),
  ('REPLACED','Replaced','User logged in again elsewhere (single-session policy)','4'),
  ('REVOKED','Revoked by admin','An admin ended the session','5'),
  ('USER_DISABLED','User disabled','User was disabled or lost all roles','6'),
  ('IP_NOT_ALLOWED','IP not allowed','Request came from an address outside the allowlist','7');

-- iam.dict_user_status（2 行）
INSERT INTO iam.dict_user_status (code, name, description, sort_order) VALUES
  ('ACTIVE','Active','Can log in','1'),
  ('DISABLED','Disabled','Cannot log in; kept so history still names the user','2');

-- iam.dict_user_type（2 行）
INSERT INTO iam.dict_user_type (code, name, description, sort_order) VALUES
  ('HUMAN','Human','An operations staff member who logs in to the console','1'),
  ('SYSTEM','System','The single SYSTEM actor for automated work; can never log in','2');

-- raw.dict_adaptor_result（4 行）
INSERT INTO raw.dict_adaptor_result (code, name, description, sort_order) VALUES
  ('RECEIVED','Received','Stored; adaptor has not converted it yet','1'),
  ('CONVERTED','Converted','Adaptor produced a unified message and an stp record','2'),
  ('PARSE_FAILED','Parse failed','Adaptor could not extract the core fields; see raw.adaptor_error','3'),
  ('IGNORED','Ignored','Valid message that is not a completed deposit (e.g. crypto pending status, status ping)','4');

-- raw.dict_error_resolution（3 行）
INSERT INTO raw.dict_error_resolution (code, name, description, sort_order) VALUES
  ('OPEN','Open','Waiting for an operator or an adaptor fix','1'),
  ('REPROCESSED','Reprocessed','Sent through the adaptor again after a fix','2'),
  ('IGNORED','Ignored','Checked by an operator and closed without processing','3');

-- risk.dict_decision_source（2 行）
INSERT INTO risk.dict_decision_source (code, name, description, sort_order) VALUES
  ('VENDOR','Risk party','Decided by the risk party through the inbox','1'),
  ('LOCAL_APPROVAL','Local approval','Released by a two-person RISK_OVERRIDE approval after a timeout','2');

-- risk.dict_inbox_result（8 行）
INSERT INTO risk.dict_inbox_result (code, name, description, sort_order) VALUES
  ('APPLIED','Applied','Took effect','1'),
  ('UNKNOWN_REQUEST','Unknown request','No review or report has this request_no','2'),
  ('MISMATCH','Mismatch','The echoed hash differs from ours; not applied','3'),
  ('CONFLICT','Conflict','Contradicts a decision already made; not applied','4'),
  ('IGNORED_TERMINAL','Ignored (final)','The review was superseded or the item is already closed','5'),
  ('IGNORED_AFTER_LOCAL','Ignored (local)','Already released by local approval; the risk party''s answer is no longer accepted','6'),
  ('CHANNEL_DISABLED','Channel disabled','risk_policy.enabled is false; not applied','7'),
  ('IGNORED_ALREADY_ACKED','Ignored (acknowledged)','The report was already acknowledged; not overwritten','8');

-- risk.dict_risk_status（5 行）
INSERT INTO risk.dict_risk_status (code, name, description, sort_order) VALUES
  ('SENT','Sent','Visible to the risk party; no decision yet','1'),
  ('APPROVED','Approved','Released: by the risk party or by a local two-person approval','2'),
  ('REJECTED','Rejected','The risk party refused; final','3'),
  ('TIMEOUT','Timed out','No decision before expires_at; a late decision or a local override can still follow','4'),
  ('SUPERSEDED','Superseded','Replaced by a newer review of the same item; final','5');

-- stp.dict_call_result（3 行）
INSERT INTO stp.dict_call_result (code, name, description, sort_order) VALUES
  ('SUCCESS','Success','RooRoo accepted the call','1'),
  ('RETRYABLE','Retryable','Timeout, 5xx or rate limit; will be retried','2'),
  ('FATAL','Fatal','Rejected; no retry, record goes to Waiting Confirm','3');

-- stp.dict_call_type（3 行）
INSERT INTO stp.dict_call_type (code, name, description, sort_order) VALUES
  ('CREATE_DEPOSIT','Create deposit','RooRoo deposit API (step 7)','1'),
  ('CONFIRM_DEPOSIT','Confirm deposit','RooRoo confirm API; response is Roo Confirm (step 8)','2'),
  ('QUERY_DEPOSIT','Query deposit','RooRoo query by data ID during manual confirm','3');

-- stp.dict_channel_status（2 行）
INSERT INTO stp.dict_channel_status (code, name, description, sort_order) VALUES
  ('ACTIVE','Active','Pushes are accepted and processed','1'),
  ('DISABLED','Disabled','Pushes are rejected by the adaptor; no new data','2');

-- stp.dict_customer_match_method（2 行）
INSERT INTO stp.dict_customer_match_method (code, name, description, sort_order) VALUES
  ('AUTO','Automatic','Match Engine compared sender keys with the whitelist','1'),
  ('MANUAL','Manual','Operator assigned the customer; a second person approved it when the setting is dual approval','2');

-- stp.dict_customer_match_result（4 行）
INSERT INTO stp.dict_customer_match_result (code, name, description, sort_order) VALUES
  ('MATCHED','Matched','Exactly one customer chosen','1'),
  ('NO_MATCH','No customer found','No active whitelist entry has any of the sender keys','2'),
  ('MULTIPLE_CUSTOMERS','More than one customer','Sender keys hit active entries of different customers','3'),
  ('CUSTOMER_SUSPENDED','Customer suspended or closed','One customer found but not active; needs an operator decision','4');

-- stp.dict_match_method（2 行）
INSERT INTO stp.dict_match_method (code, name, description, sort_order) VALUES
  ('AUTO','Automatic','Matched by the Match Engine from the confirm response','1'),
  ('MANUAL','Manual','Operator entered a RooRoo data ID in the console','2');

-- stp.dict_match_status（2 行）
INSERT INTO stp.dict_match_status (code, name, description, sort_order) VALUES
  ('MATCHED','Matched','RooRoo record agrees with the deposit; deposit can be Done','1'),
  ('MISMATCH','Mismatch','RooRoo record differs from the deposit (see mismatch_fields)','2');

-- stp.dict_rail（2 行）
INSERT INTO stp.dict_rail (code, name, description, sort_order) VALUES
  ('FIAT','Fiat','Bank transfer deposit (account number, BSB, reference)','1'),
  ('CRYPTO','Crypto','On-chain deposit (address, network, tag)','2');

-- stp.dict_rooroo_source（4 行）
INSERT INTO stp.dict_rooroo_source (code, name, description, sort_order) VALUES
  ('CONFIRM_RESPONSE','Confirm response','Roo Confirm returned by the confirm API (step 8)','1'),
  ('MANUAL_QUERY','Manual query','Returned by the query API for an ID an operator entered','2'),
  ('TRANSFER_RESPONSE','Transfer response','The answer to the deposit call itself: Integral confirms a credit in the same call','3'),
  ('EVENT_QUERY','Events query','Found in the events Integral reported for the deposit''s external transaction id, after the answer to the credit was lost','4');

-- stp.dict_txn_status（5 行）
INSERT INTO stp.dict_txn_status (code, name, description, is_final, sort_order) VALUES
  ('NEW','New','Inserted from a unified message; waiting for the match run','false','1'),
  ('PROCESSING','Processing','Claimed by the Match Engine','false','2'),
  ('WAITING_CONFIRM','Waiting Confirm','An error occurred; an operator must act (see wc_reason)','false','3'),
  ('DONE','Done','Credited and confirmed on RooRoo, or matched manually','true','4'),
  ('FAILED','Failed','Closed without crediting; rarely used','true','5');

-- stp.dict_wc_reason（7 行）
INSERT INTO stp.dict_wc_reason (code, name, description, sort_order) VALUES
  ('NO_CUSTOMER_MATCH','Customer not matched','No active whitelist entry matches the sender details','1'),
  ('ROOROO_DEPOSIT_FAILED','RooRoo deposit failed','Create-deposit call still failing after retries','2'),
  ('OTHER','Other','Any other error; see status_history.note','5'),
  ('MULTIPLE_CUSTOMERS','Matches more than one customer','The sender details match active whitelist entries of different customers','6'),
  ('RISK_REJECTED','Risk rejected','The risk party refused this deposit; re-review or mark it failed','6'),
  ('CUSTOMER_SUSPENDED','Customer suspended or closed','Exactly one customer matched, but that customer is suspended or closed','7'),
  ('RISK_TIMEOUT','Risk timed out','The risk party did not answer in time; re-review, release locally, or mark it failed','7');

-- stp.dict_withdrawal_status（5 行）
INSERT INTO stp.dict_withdrawal_status (code, name, description, sort_order) VALUES
  ('PENDING','Pending','Entered (and approved, if that is required); not yet sent to RooRooEx','1'),
  ('PROCESSING','Processing','Being sent to RooRooEx; the attempt has been claimed','2'),
  ('DONE','Done','RooRooEx confirmed the debit','3'),
  ('FAILED','Failed','Refused by RooRooEx, or never sent; nothing was debited','4'),
  ('NEEDS_REVIEW','Needs review','Outcome unknown or unconfirmed; never resent; funds stay reserved until an operator resolves it','5');
