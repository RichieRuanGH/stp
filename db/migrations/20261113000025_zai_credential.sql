-- Zai API credentials, managed from the console instead of the environment.
--
-- A LIST, not one row: a credential is added, never replaced, and exactly one of them is in use at
-- a time (`enabled`). Which one is chosen on the Zai configuration page. Keeping the old ones means
-- a production credential and a pre-live one can sit side by side, and going back is a click.
--
-- Built the way `stp.rooroo_connection` is (decided 2026-10-13 for RooRooEx, and the same here):
--   - the credentials are AES-256-GCM values (`v1:<nonce>:<tag>:<data>`) sealed by the application
--     with `SECRET_BOX_KEY`; the database never sees one in plain and holds no key. The CHECKs only
--     insist the stored text has that shape, so a plain value cannot be written by mistake. All
--     three of Zai's auth credentials are sealed: client id, client secret and scope.
--   - every change needs an audit event in the same transaction (deferred trigger).
--
-- What is not secret is plain, so the page can show it: a name to tell the records apart, whether
-- it is for production or pre-live, and the three addresses. The addresses are typed in when the
-- credential is added; nothing here presets them. `environment` is a label the operator picks, and
-- is not used to derive an address.
--
-- A credential never changes once stored: the secrets cannot be read back to be edited, so a
-- correction is a new credential. Only the enabled flag moves (and who/when). Never deleted.

-- migrate:up

CREATE TABLE stp.zai_credential (
  credential_id      uuid        PRIMARY KEY,                 -- UUIDv7 from the application
  name               text        NOT NULL CHECK (btrim(name) <> '' AND name = btrim(name) AND char_length(name) <= 100),
  environment        text        NOT NULL CHECK (environment IN ('PRODUCTION', 'PRELIVE')),
  token_url          text        NOT NULL CHECK (token_url ~ '^https://\S+[^/\s]$'),
  core_api_url       text        NOT NULL CHECK (core_api_url ~ '^https://\S+[^/\s]$'),
  platform_api_url   text        NOT NULL CHECK (platform_api_url ~ '^https://\S+[^/\s]$'),
  client_id_enc      text        NOT NULL CHECK (client_id_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  client_secret_enc  text        NOT NULL CHECK (client_secret_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  scope_enc          text        NOT NULL CHECK (scope_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  enabled            boolean     NOT NULL DEFAULT false,
  enabled_at         timestamptz,                             -- when it was last switched on
  enabled_by         uuid        REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid        NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_zai_credential_enabled CHECK (
    (enabled_at IS NULL) = (enabled_by IS NULL) AND (NOT enabled OR enabled_at IS NOT NULL))
);

-- At most one credential is in use. The constant makes every enabled row collide with the others.
CREATE UNIQUE INDEX ux_zai_credential_one_enabled ON stp.zai_credential ((true)) WHERE enabled;
CREATE UNIQUE INDEX ux_zai_credential_name ON stp.zai_credential (lower(name));
CREATE INDEX ix_zai_credential_created_by ON stp.zai_credential (created_by);
CREATE INDEX ix_zai_credential_enabled_by ON stp.zai_credential (enabled_by) WHERE enabled_by IS NOT NULL;

CREATE FUNCTION stp.zai_credential_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER trg_zai_credential_guard BEFORE UPDATE ON stp.zai_credential
  FOR EACH ROW EXECUTE FUNCTION stp.zai_credential_guard();

CREATE TRIGGER trg_zai_credential_no_delete BEFORE DELETE ON stp.zai_credential
  FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();
CREATE TRIGGER trg_zai_credential_no_truncate BEFORE TRUNCATE ON stp.zai_credential
  FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE CONSTRAINT TRIGGER trg_audit_zai_credential
  AFTER INSERT OR UPDATE ON stp.zai_credential
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

INSERT INTO audit.dict_event_type VALUES
  ('ZAI_CREDENTIAL_ENABLED', 'DATA_CHANGE', 'Zai credential switched on', 'An operator chose which Zai credential the system uses; detail names it and the one it replaced', true, 80),
  ('ZAI_CALLED',             'SYSTEM',      'Zai API called',             'A call was made to Zai (a credential check: a token request); detail says whether it worked, never a token or a secret', false, 81);

-- migrate:down

-- The two audit event types stay: an audit log that has used them refuses to lose them.
DROP TABLE stp.zai_credential;
DROP FUNCTION stp.zai_credential_guard();
