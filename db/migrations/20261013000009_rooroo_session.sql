-- The Integral session token, kept sealed between calls.
--
-- Signing in to Integral costs an OTP code and yields a token that lives hours (10 on UAT). Held
-- only in memory, every restart and every instance would sign in again; kept here, the token is
-- reused until shortly before it expires. Decided 2026-10-14: the token and the details that go
-- with it are stored encrypted, like the password and the authenticator seed.
--
-- One row, for the one connection. `token_enc` is an AES-256-GCM value (`v1:…`) sealed by the
-- application with `SECRET_BOX_KEY`; the CHECK only insists on that shape, so a plain token cannot
-- be written by mistake. `connection_version` says which credentials the token was obtained with:
-- a hash of the connection's address, organisation, user and the dates its two secrets were last
-- changed. Anything that changes the credentials changes it, and a token for other credentials is
-- ignored; switching the connection on or off does not, so that does not cost an OTP.
--
-- Not audited and not append-only: it is a cache of something that can be obtained again, replaced
-- on every sign-in. The sign-in itself is audited where it is asked for.

-- migrate:up

CREATE TABLE stp.rooroo_session (
  connection_id       smallint    PRIMARY KEY REFERENCES stp.rooroo_connection (connection_id) ON DELETE RESTRICT,
  connection_version  text        NOT NULL CHECK (connection_version ~ '^[0-9a-f]{64}$'),
  token_enc           text        NOT NULL CHECK (token_enc ~ '^v1:[^:\s]+:[^:\s]+:[^:\s]+$'),
  obtained_at         timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL CHECK (expires_at > obtained_at)
);

-- migrate:down

DROP TABLE stp.rooroo_session;
