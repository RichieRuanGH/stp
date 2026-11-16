-- The BPAY biller code and customer reference (CRN) of the wallet, kept with the link.
--
-- Zai gives every wallet a BPAY biller code and CRN when the user is created; nothing is generated.
-- They are stored so the Zai accounts list can show them without a call to Zai per row, and are
-- refreshed with the rest of what was last read. Like the virtual account's BSB and number they are
-- only ever sent to the console for a user Zai has approved (see `receivingBlock` in the API).
-- The two come together or not at all.

-- migrate:up

ALTER TABLE stp.zai_customer_link
  ADD COLUMN bpay_biller_code text,
  ADD COLUMN bpay_crn         text,
  ADD CONSTRAINT ck_zai_link_bpay_together CHECK ((bpay_biller_code IS NULL) = (bpay_crn IS NULL));

-- migrate:down

ALTER TABLE stp.zai_customer_link
  DROP CONSTRAINT ck_zai_link_bpay_together,
  DROP COLUMN bpay_crn,
  DROP COLUMN bpay_biller_code;
