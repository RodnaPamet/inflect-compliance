-- Whether this workspace's framework pages compare two dates of its coverage
-- history. Off by default: a new report starts switched off
-- (docs/reasoning/ROADMAP.md). The history itself is recorded either way.
--
-- One column with a constant default: a catalogue-only change, and the
-- previous image neither reads nor writes it. Every reader of the table waits
-- behind it while it waits (a running pg_dump holds it that long), so it gives
-- up after 60 seconds. A second run is safe.
SET lock_timeout = '60s';

ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN IF NOT EXISTS "coverageHistoryEnabled" BOOLEAN NOT NULL DEFAULT false;

RESET lock_timeout;
