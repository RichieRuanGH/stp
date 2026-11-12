-- Which customer accounts have had their WHOLE event history read from Integral.
--
-- A normal sync asks for events from a date on (today, or three days back at night). That is right
-- once the history is in, but a new account, or a table that has just been created, has no history:
-- the first read of an account has to ask for everything. This table is how the sync knows which
-- accounts have had that read, so every account gets its full history exactly once, however late
-- it joins.
--
--   backfilled_at  when the full history was stored; null while it has not been (the attempt failed).
--   attempted_at   the last time a full read was tried.
--   error          why the last try failed; null when it worked. An account whose full read keeps
--                  failing (one Integral does not know, say) is retried by every sync run, but does
--                  not make the console's page-open check call Integral each time.
--
-- A full read is all or nothing: it is stored, and the row written, in one transaction, and only
-- after every page was read.

-- migrate:up

CREATE TABLE stp.history_event_backfill (
  ledger_provider      text NOT NULL,
  ledger_cpty_org      text NOT NULL,
  ledger_cpty_account  text NOT NULL,
  attempted_at         timestamptz NOT NULL,
  backfilled_at        timestamptz,
  events               integer NOT NULL DEFAULT 0 CHECK (events >= 0),
  error                text,
  PRIMARY KEY (ledger_provider, ledger_cpty_org, ledger_cpty_account),
  CONSTRAINT ck_backfill_outcome CHECK ((backfilled_at IS NULL) = (error IS NOT NULL))
);

-- migrate:down

DROP TABLE stp.history_event_backfill;
