-- A Zai credential can be deleted from the console (decided 2026-11-13).
--
-- `20261113000025` made a stored credential immutable and undeletable. The immutable part stays:
-- the secrets cannot be read back, so to correct a credential the operator deletes it and adds it
-- again. What changes is that delete is now allowed, including the credential in use: the system
-- then has no credential and Zai cannot be connected until another is switched on, which is what
-- the console says.
--
-- The guard trigger is untouched, so nothing but the enabled flag can be changed. A delete, like any
-- other change, needs an audit event in the same transaction, so the audit trigger now covers it.
-- TRUNCATE stays refused.

-- migrate:up

DROP TRIGGER trg_zai_credential_no_delete ON stp.zai_credential;

DROP TRIGGER trg_audit_zai_credential ON stp.zai_credential;
CREATE CONSTRAINT TRIGGER trg_audit_zai_credential
  AFTER INSERT OR UPDATE OR DELETE ON stp.zai_credential
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();

-- migrate:down

CREATE TRIGGER trg_zai_credential_no_delete BEFORE DELETE ON stp.zai_credential
  FOR EACH ROW EXECUTE FUNCTION stp.forbid_change();

DROP TRIGGER trg_audit_zai_credential ON stp.zai_credential;
CREATE CONSTRAINT TRIGGER trg_audit_zai_credential
  AFTER INSERT OR UPDATE ON stp.zai_credential
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit.require_event();
