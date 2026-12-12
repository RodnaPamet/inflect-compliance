-- Infleqt Audit 3c (#6238; owner decision 69): an auditor's own switch for the
-- bells an evidence request's status changes ring. Off by default; read only in
-- an audit edition workspace. A plain column with a default: no backfill, no
-- lock beyond the catalogue update, and an older container ignores it.
ALTER TABLE "TenantMembership"
    ADD COLUMN "evidenceRequestStatusBells" BOOLEAN NOT NULL DEFAULT false;
