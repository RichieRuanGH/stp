-- Which Zai user belongs to which customer, and the pay-in accounts that user has.
--
-- One row per (customer, environment): a customer has at most one Zai user in production and one in
-- pre-live. The key is the ENVIRONMENT, not the credential: credentials are rotated by deleting and
-- adding, but the Zai users of one environment stay, while a pre-live user means nothing in
-- production. The console only ever shows the rows of the environment the credential in use belongs to.
--
-- A row is either CREATED (this system created the Zai user) or LINKED (an operator claimed a user
-- that already existed on Zai). The Zai user is the customer's pay-in account holder: its wallet is
-- where deposits land, its virtual account (BSB + account number) is what the customer pays to. The
-- virtual account columns are empty until one is created, and the wallet is empty until it is read from
-- Zai, so a creation that stopped half way can be finished from the same row.
--
-- verification_state / held_state are the last values read from Zai (`state_refreshed_at` says when).
-- Nothing here is personal data beyond the name Zai holds: email and the rest are read live.
--
-- Unlinking deletes the row and touches nothing on Zai. Every change, delete included, needs an audit
-- event in the same transaction (deferred trigger), as for `stp.zai_credential`.

-- migrate:up

CREATE TABLE stp.zai_customer_link (
  link_id             uuid        PRIMARY KEY,                 -- UUIDv7 from the application
  customer_id         uuid        NOT NULL REFERENCES customer.customer (customer_id) ON DELETE RESTRICT,
  environment         text        NOT NULL CHECK (environment IN ('PRODUCTION', 'PRELIVE')),
  zai_user_id         text        NOT NULL CHECK (zai_user_id = btrim(zai_user_id) AND zai_user_id <> ''),
  origin              text        NOT NULL CHECK (origin IN ('CREATED', 'LINKED')),
  display_name        text,                                    -- the name Zai holds, for the list only
  wallet_account_id   text        CHECK (wallet_account_id IS NULL OR wallet_account_id = btrim(wallet_account_id) AND wallet_account_id <> ''),
  virtual_account_id  text,
  va_routing_number   text,                                    -- the BSB
  va_account_number   text,
  va_status           text        CHECK (va_status IS NULL OR va_status IN
                        ('pending_activation', 'active', 'activation_failed', 'disabled', 'closed')),
  verification_state  text,
  held_state          boolean,
  state_refreshed_at  timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid        NOT NULL REFERENCES iam.user_account (user_id) ON DELETE RESTRICT,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- The virtual account is a unit: its id, BSB, account number and status come together.
  CONSTRAINT ck_zai_link_va_together CHECK (
    (virtual_account_id IS NULL) = (va_routing_number IS NULL)
    AND (virtual_account_id IS NULL) = (va_account_number IS NULL)
    AND (virtual_account_id IS NULL) = (va_status IS NULL)),
  -- A virtual account hangs off a wallet.
  CONSTRAINT ck_zai_link_va_needs_wallet CHECK (virtual_account_id IS NULL OR wallet_account_id IS NOT NULL)
);

-- A customer has one Zai user per environment; a Zai user and a wallet belong to one customer.
CREATE UNIQUE INDEX ux_zai_link_customer     ON stp.zai_customer_link (customer_id, environment);
CREATE UNIQUE INDEX ux_zai_link_user         ON stp.zai_customer_link (environment, zai_user_id);
CREATE UNIQUE INDEX ux_zai_link_wallet       ON stp.zai_customer_link (environment, wallet_account_id)
  WHERE wallet_account_id IS NOT NULL;
CREATE INDEX ix_zai_link_created_by          ON stp.zai_customer_link (created_by);

CREATE FUNCTION stp.zai_customer_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER trg_zai_customer_link_guard BEFORE UPDATE ON stp.zai_customer_link
  FOR EACH ROW EXECUTE FUNCTION stp.zai_customer_link_guard();

CREATE TRIGGER trg_zai_customer_link_no_truncate BEFORE TRUNCATE ON stp.zai_customer_link
  FOR EACH STATEMENT EXECUTE FUNCTION stp.forbid_change();

CREATE CONSTRAINT TRIGGER trg_audit_zai_customer_link
  AFTER INSERT OR UPDATE OR DELETE ON stp.zai_customer_link
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

-- migrate:down

DROP TABLE stp.zai_customer_link;
DROP FUNCTION stp.zai_customer_link_guard();
