-- Dev and test seed. NEVER run against production.
--
-- Creates the two users the developer guide names (section 3): `lena` as OPERATOR and `mia`
-- as ADMIN. Integration tests use `lena` as the human actor, because several rules need one:
--   * raw.raw_message.entered_by must be a human who holds DEPOSIT_MANUAL_ENTRY
--     (raw.check_manual_entry → iam.has_permission)
--   * ck_raw_entered_by_human forbids the SYSTEM user there
--   * DEPOSIT_MANUAL_ENTERED is human_only in audit.dict_event_type
--
-- No passwords. `iam.local_credential` stays empty until the auth module exists; these users
-- can be actors in the database but cannot sign in. Passwords need Argon2id and a pepper from
-- the secret manager, which is that module's work, not a value to be committed here.
--
-- Idempotent: every INSERT is ON CONFLICT DO NOTHING, and the audit event is written through a
-- CTE on RETURNING, so a second run inserts nothing and writes no event either. That matters
-- because the rows cannot be removed again: deleting an iam.user_role row raises unless two
-- active human Admins remain (iam.check_admin_exists), and with one seeded Admin that never
-- holds. A clean slate means dropping and re-applying the schema, not deleting rows.
--
-- Only one Admin is seeded on purpose. iam.bootstrap_open() stays true while fewer than two
-- active human Admins exist, which is what lets this script create users and grant roles with
-- no approval request. Seeding a second Admin would close that door mid-script.

\set sys '00000000-0000-7000-8000-000000000001'
\set lena '00000000-0000-7000-8000-00000000d001'
\set mia '00000000-0000-7000-8000-00000000d002'

BEGIN;

-- One request id per run, so the seeded events can be told apart from a test's own.
\set req 'dev-seed'

WITH inserted AS (
  INSERT INTO iam.user_account (user_id, user_type, username, display_name, email, status,
                                created_by, updated_by)
  VALUES
    (:'lena', 'HUMAN', 'lena', 'Lena (dev operator)', 'lena@example.invalid', 'ACTIVE',
     :'sys', :'sys'),
    (:'mia',  'HUMAN', 'mia',  'Mia (dev admin)',     'mia@example.invalid',  'ACTIVE',
     :'sys', :'sys')
  ON CONFLICT (user_id) DO NOTHING
  RETURNING *
)
-- trg_audit_user (deferred) refuses the transaction unless each inserted row has an audit
-- event naming iam.user_account in the same txid.
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id,
                             object_table, object_id, after_data)
SELECT 'DATA_CHANGE', 'RECORD_CREATED', 'SUCCESS', :'sys', :'req',
       'iam.user_account', i.user_id::text, to_jsonb(i)
FROM inserted i;

WITH granted AS (
  INSERT INTO iam.user_role (user_id, role_id, granted_at, granted_by)
  SELECT v.user_id, r.role_id, now(), :'sys'
  FROM (VALUES (:'lena'::uuid, 'OPERATOR'), (:'mia'::uuid, 'ADMIN')) AS v(user_id, role_code)
  JOIN iam.role r ON r.role_code = v.role_code
  ON CONFLICT (user_id, role_id) DO NOTHING
  RETURNING *
)
-- trg_audit_user_role (deferred) checks only that an event names iam.user_role in this txid.
-- RECORD_CREATED is used rather than ROLE_GRANTED because ROLE_GRANTED is human_only and the
-- actor here is SYSTEM; audit.check_actor would refuse it.
INSERT INTO audit.event_log (category, event_type, outcome, actor_user_id, request_id,
                             object_table, object_id, after_data)
SELECT 'DATA_CHANGE', 'RECORD_CREATED', 'SUCCESS', :'sys', :'req',
       'iam.user_role', g.user_id::text, to_jsonb(g)
FROM granted g;

COMMIT;

-- Proof rather than hope: the seed is only useful if lena can actually enter a deposit.
SELECT
  (SELECT count(*) FROM iam.user_account WHERE user_type = 'HUMAN') AS human_users,
  iam.has_permission(:'lena', 'DEPOSIT_MANUAL_ENTRY') AS lena_may_enter_deposits,
  iam.bootstrap_open() AS bootstrap_still_open;
