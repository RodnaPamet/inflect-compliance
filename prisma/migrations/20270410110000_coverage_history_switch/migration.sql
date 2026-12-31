-- Whether this workspace's framework pages compare two dates of its coverage
-- history. Off by default: a new report starts switched off
-- (docs/reasoning/ROADMAP.md). The history itself is recorded either way.
--
-- One column with a constant default: a catalogue-only change, and the
-- previous image neither reads nor writes it.
ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN IF NOT EXISTS "coverageHistoryEnabled" BOOLEAN NOT NULL DEFAULT false;
