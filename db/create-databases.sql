-- Creates the STP Console's own database and role inside the EXISTING PostgreSQL server.
--
-- Isolation (Richie, 2026-10-07): the new system gets its own database, not its own server.
-- PostgreSQL databases cannot query each other, so nothing here can read or write the old
-- system's `balance_ops_db`. The old database, its tables and its roles are not touched by
-- this file.
--
-- What IS shared: the server process, the data volume and the port. `docker compose down -v`
-- on the old project would delete both databases. Acceptable for development; production
-- gets its own instance.
--
-- Run as a superuser (balance_ops_user). See `pnpm db:create`.
-- Takes :stp_password from the caller (-v stp_password=...), so no secret lives in this file.

\set ON_ERROR_STOP on

-- The application role. NOT a superuser: it owns its own databases and nothing else.
-- A plain CREATE ROLE would fail on re-run, so it is created only when missing.
SELECT format('CREATE ROLE stp_user LOGIN PASSWORD %L', :'stp_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stp_user') \gexec

-- Keep the password in step with the caller on a re-run.
SELECT format('ALTER ROLE stp_user LOGIN PASSWORD %L', :'stp_password') \gexec

-- CREATE DATABASE cannot run inside a transaction or an IF NOT EXISTS, hence \gexec.
SELECT 'CREATE DATABASE stp_db OWNER stp_user'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'stp_db') \gexec

-- Integration tests run against a real PostgreSQL (developer-guide section 12), on their own
-- database so a test run can drop and rebuild it without touching development data.
SELECT 'CREATE DATABASE stp_db_test OWNER stp_user'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'stp_db_test') \gexec

-- By default PUBLIC may connect to any database. Revoke it on OURS only, so the old system's
-- roles (balance_ops_user aside, which is a superuser, and grafana_reader) cannot reach the
-- new data. Nothing is revoked on the old databases.
REVOKE CONNECT ON DATABASE stp_db FROM PUBLIC;
REVOKE CONNECT ON DATABASE stp_db_test FROM PUBLIC;
GRANT CONNECT ON DATABASE stp_db TO stp_user;
GRANT CONNECT ON DATABASE stp_db_test TO stp_user;

-- Not done on purpose: stp_user can still OPEN a connection to the old databases, because
-- PostgreSQL grants CONNECT to PUBLIC by default and privileges are additive — revoking it
-- from one role does not override PUBLIC's grant. Blocking it would mean revoking PUBLIC's
-- CONNECT on the OLD databases and re-granting it to the old roles, which changes the old
-- system's permissions and risks breaking Grafana.
--
-- It is left as it is because the goal here is SEPARABILITY, not hardened access control: the
-- new system's data lives in its own database so it can be moved to its own server later
-- (Richie, 2026-10-07). stp_user can read nothing in the old databases anyway — every table
-- there belongs to balance_ops_user and no grants were given.

-- The external risk party's role. It can read four views and INSERT into two inboxes in the `risk`
-- schema, and nothing else: those grants are made by `risk.grant_vendor_access` (called by the risk
-- migration, and re-runnable with `pnpm db:risk-grants` if the role is created after it).
--
-- Roles are cluster-wide, so every database on the server sees it, and the privilege test in the
-- test database needs it to exist. It is created NOLOGIN unless a password is passed in
-- (-v risk_vendor_password=...), so no secret lives in this file and nobody can log in as it by
-- accident. To give the risk party access, set the password on purpose:
--   ALTER ROLE risk_vendor LOGIN PASSWORD '...';
\if :{?risk_vendor_password}
SELECT format('CREATE ROLE risk_vendor LOGIN PASSWORD %L', :'risk_vendor_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'risk_vendor') \gexec
SELECT format('ALTER ROLE risk_vendor LOGIN PASSWORD %L', :'risk_vendor_password') \gexec
\else
SELECT 'CREATE ROLE risk_vendor NOLOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'risk_vendor') \gexec
\endif
ALTER ROLE risk_vendor CONNECTION LIMIT 5;
ALTER ROLE risk_vendor SET statement_timeout = '10s';
ALTER ROLE risk_vendor SET idle_in_transaction_session_timeout = '30s';
-- CONNECT was revoked from PUBLIC above, so the role needs its own grant. Only on the real
-- database: the test database never needs a login as this role.
GRANT CONNECT ON DATABASE stp_db TO risk_vendor;

\echo 'stp_user, stp_db and stp_db_test are ready.'
