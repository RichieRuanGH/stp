-- The RooRooEx (Integral) connection, managed from the console instead of the environment.
--
-- One row: which Integral to talk to, as which broker user, and the two secrets that user needs —
-- the login password and the seed of its authenticator (the OTP source). Decided 2026-10-13: the
-- account and OTP settings are entered and changed on a page, and the secrets are stored
-- encrypted and never shown again.
--
-- `password_enc` and `totp_secret_enc` are AES-256-GCM values (`v1:<nonce>:<tag>:<data>`) sealed
-- by the application with `SECRET_BOX_KEY`; the database never sees a plain secret and has no key.
-- The CHECKs only insist the stored text has that shape, so a plain password cannot be written
-- here by mistake. Nothing reads these two columns except the code that signs in to Integral.
--
-- `enabled` starts false: saving credentials does not by itself let the system move money. While
-- it is false (or no row exists), crediting stops before sending and the deposit goes to Waiting
-- Confirm as "not sent", which is safe to retry.
--
-- Every change needs an audit event in the same transaction (deferred trigger, as for the other
-- configuration tables).

-- migrate:up

CREATE TABLE stp.rooroo_connection (
  connection_id        smallint    PRIMARY KEY CHECK (connection_id = 1),
  base_url             text        NOT NULL CHECK (base_url ~ '^https://\S+[^/\s]$'),
  login_org            text        NOT NULL CHECK (btrim(login_org) <> '' AND login_org = btrim(login_org)),
  username             text        NOT NULL CHECK (btrim(username) <> '' AND username = btrim(username)),
  password_enc         text        NOT NULL CHECK (password_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  totp_secret_enc      text        NOT NULL CHECK (totp_secret_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  password_changed_at  timestamptz NOT NULL,
  totp_changed_at      timestamptz NOT NULL,
  enabled              boolean     NOT NULL DEFAULT false,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid        NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT
);

CREATE CONSTRAINT TRIGGER trg_audit_rooroo_connection
  AFTER INSERT OR UPDATE OR DELETE ON stp.rooroo_connection
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

-- migrate:down

DROP TABLE stp.rooroo_connection;
