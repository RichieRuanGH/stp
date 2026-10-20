-- The balance Integral last reported for each ledger, kept locally.
--
-- Every successful `depositAmount` / `withdrawAmount` answers with the ledger's new `balance` and
-- `available` (decided 2026-10-13: these are what the local system is updated from; Integral
-- does not echo the amount, so the balance is the only figure it gives back about the ledger).
-- This is the CURRENT state, one row per ledger and currency, replaced by each newer answer.
-- Its history is already kept: every answer is stored in full on the call log, and
-- `source_record_id` names the credit whose answer this row comes from.
--
-- `currency` is the code Integral booked the credit in (its `ccy`), not our spelling: the
-- balance is Integral's figure for that currency.
--
-- Sign: as in the transfer answers, from the customer's side (positive = what the customer
-- holds). Other transfers on the same ledger change it between our calls, so it is "as Integral
-- said at `as_of`", never "what we computed".
--
-- Not append-only on purpose: a current-state table is overwritten. `as_of` guards the order — an
-- answer that is older than the one stored does not replace it.

-- migrate:up

CREATE TABLE stp.ledger_balance (
  rooroo_user_id   text          NOT NULL REFERENCES customer.customer (rooroo_user_id) ON DELETE RESTRICT,
  currency         text          NOT NULL CHECK (currency = btrim(currency) AND currency <> ''),
  balance          numeric(38,18) NOT NULL,
  available        numeric(38,18) NOT NULL,
  source_record_id bigint        NOT NULL REFERENCES stp.rooroo_record (rooroo_record_id) ON DELETE RESTRICT,
  as_of            timestamptz   NOT NULL,
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (rooroo_user_id, currency)
);

CREATE INDEX ix_ledger_balance_record ON stp.ledger_balance (source_record_id);

-- migrate:down

DROP TABLE stp.ledger_balance;
