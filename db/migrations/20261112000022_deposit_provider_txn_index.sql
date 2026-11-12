-- An index for finding a deposit by its transaction number alone.
--
-- The history events sync marks an Integral event as ours when its `externalTransactionId` equals a
-- deposit's `provider_txn_id`. The only unique index on that column leads with `channel_code`, so
-- looking a number up without the channel scans the table, once per event read.
--
-- Plain (not unique): the same number may exist on two channels. Withdrawals need nothing: their
-- external id already has `ux_withdrawal_external_id` (on lower(...)), which the lookup uses.

-- migrate:up

CREATE INDEX ix_txn_provider_txn_id ON stp.deposit_transaction (provider_txn_id);

-- migrate:down

DROP INDEX stp.ix_txn_provider_txn_id;
