-- Infleqt Audit 4Ul (#6455; owner decisions 148-151): the firm's restrictions
-- on the client, set per evidence request.
--   restrictClientVisibility  only the client users the request is asked of see it
--   restrictClientDownloads   a client user downloads only the files they uploaded
--   restrictClientColleagues  no client user adds colleagues to it
-- All off by default, so every existing request reads exactly as before. A
-- constant default makes each ADD COLUMN a catalogue change, with no rewrite.

ALTER TABLE "AuditEvidenceRequest"
    ADD COLUMN "restrictClientVisibility" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "restrictClientDownloads" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "restrictClientColleagues" BOOLEAN NOT NULL DEFAULT false;
