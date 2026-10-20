-- migrate:up

-- Closed customers are removed after a while.
--
-- Decided 2026-10-15: a closed customer is a deleted customer. After a retention time set on the
-- Access policy page, the system moves it to DELETED: it disappears from every list and menu.
--
-- The row itself stays. A customer cannot be physically deleted without breaking what the
-- database promises elsewhere: every customer has an append-only change-log history, and deposits,
-- match attempts, ledger balances and approval requests point at it with ON DELETE RESTRICT.
-- DELETED is the end of a customer's life: nothing changes it afterwards.

INSERT INTO customer.dict_customer_status VALUES
  ('DELETED', 'Deleted', 'Closed and past the retention time; removed from lists, kept for history', 4);

ALTER TABLE iam.security_policy
  ADD COLUMN closed_customer_retention_days smallint NOT NULL DEFAULT 30
  CONSTRAINT ck_policy_closed_retention CHECK (closed_customer_retention_days BETWEEN 1 AND 3650);

-- DELETED comes only from CLOSED, and is final.
CREATE FUNCTION customer.guard_deleted_customer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'DELETED' THEN
    RAISE EXCEPTION 'customer % is deleted and cannot change', OLD.customer_id;
  END IF;
  IF NEW.status = 'DELETED' AND OLD.status <> 'CLOSED' THEN
    RAISE EXCEPTION 'only a closed customer can be deleted (customer % is %)', OLD.customer_id, OLD.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_customer_deleted_guard BEFORE UPDATE ON customer.customer
  FOR EACH ROW EXECUTE FUNCTION customer.guard_deleted_customer();

-- A closed or deleted customer has no usable whitelist entries: none can be added to one or
-- switched on again.
CREATE FUNCTION customer.require_open_customer_for_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND EXISTS (
       SELECT 1 FROM customer.customer c
       WHERE c.customer_id = NEW.customer_id AND c.status IN ('CLOSED', 'DELETED')) THEN
    RAISE EXCEPTION 'customer % is closed, so whitelist entry % cannot be active', NEW.customer_id, NEW.entry_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_whitelist_open_customer BEFORE INSERT OR UPDATE OF status ON customer.whitelist_entry
  FOR EACH ROW EXECUTE FUNCTION customer.require_open_customer_for_entry();

-- migrate:down

DROP TRIGGER trg_whitelist_open_customer ON customer.whitelist_entry;
DROP FUNCTION customer.require_open_customer_for_entry();
DROP TRIGGER trg_customer_deleted_guard ON customer.customer;
DROP FUNCTION customer.guard_deleted_customer();
ALTER TABLE iam.security_policy DROP COLUMN closed_customer_retention_days;
DELETE FROM customer.dict_customer_status WHERE code = 'DELETED';
