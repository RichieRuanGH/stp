-- Deposit and withdrawal events Integral reports for our customers' accounts (`accountEvents`),
-- kept locally, and a one-row record of the last sync.
--
-- `stp.history_event`: one row per Integral event, keyed by Integral's own `transactionId`. The
-- event body does not say which account it belongs to (the query does), so the account the call
-- was made for is stored with each row.
--
--   source_stp    true when the event's `externalTransactionId` is the external transaction id of
--                 a deposit (`stp.deposit_transaction.provider_txn_id`) or a withdrawal
--                 (`stp.withdrawal_transaction.external_transaction_id`) of this system, false when
--                 the movement was made some other way. No other id takes part in the match. It is
--                 recomputed each time the event is read again, so a transaction recorded after the
--                 event was first seen is picked up.
--   refreshed_at  when this event was last read from Integral.
--
-- `amount` has Integral's sign (negative for a withdrawal). `balance` is from the BROKER's side: a
-- customer deposit shows as a negative balance. `stp.ledger_balance` is from the customer's side, so
-- this column must never be copied into it.
--
-- Not append-only: an event never changes on Integral, but its `source_stp` and `refreshed_at` do.
--
-- `stp.history_event_sync_state`: always exactly one row, what the last sync run did. The console's
-- 60-minute rule reads `last_success_at`, so a day with no events does not make every page open call
-- Integral again. The first run inserts the row; there is no seed.

-- migrate:up

CREATE TABLE stp.history_event (
  transaction_id           text PRIMARY KEY CHECK (btrim(transaction_id) <> ''),
  event_type               text NOT NULL CHECK (event_type IN ('Deposit', 'Withdraw')),
  external_transaction_id  text,
  ticket                   text,
  notes                    text,
  integral_user            text,
  created_date             timestamptz NOT NULL,
  amount                   numeric(38,18) NOT NULL,
  balance                  numeric(38,18) NOT NULL,
  currency                 text NOT NULL CHECK (currency = btrim(currency) AND currency <> ''),
  ledger_provider          text NOT NULL,
  ledger_cpty_org          text NOT NULL,
  ledger_cpty_account      text NOT NULL,
  source_stp               boolean NOT NULL,
  refreshed_at             timestamptz NOT NULL
);

CREATE INDEX ix_history_event_created ON stp.history_event (created_date DESC);
CREATE INDEX ix_history_event_ledger ON stp.history_event (ledger_cpty_org, ledger_cpty_account);
CREATE INDEX ix_history_event_currency ON stp.history_event (currency);
CREATE INDEX ix_history_event_external ON stp.history_event (external_transaction_id);

CREATE TABLE stp.history_event_sync_state (
  id               smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_attempt_at  timestamptz NOT NULL,
  last_success_at  timestamptz,
  last_trigger     text NOT NULL CHECK (last_trigger IN ('PAGE_OPEN', 'UPDATE_BUTTON', 'NIGHTLY')),
  last_from_date   date NOT NULL,
  last_ledgers     integer NOT NULL CHECK (last_ledgers >= 0),
  last_events      integer NOT NULL CHECK (last_events >= 0),
  last_inserted    integer NOT NULL CHECK (last_inserted >= 0),
  last_failures    integer NOT NULL CHECK (last_failures >= 0),
  last_error       text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- migrate:down

DROP TABLE stp.history_event_sync_state;
DROP TABLE stp.history_event;
