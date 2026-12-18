-- Infleqt Audit 4Uj (#6453): a release date. A drafted request reaches the
-- client on that day by itself (owner decisions 136-142).
--
-- A draft may carry the day it is to be opened, whether that opening emails
-- the people asked, who scheduled it and when. The daily release job opens it
-- as the person who scheduled it, their authority read again on the day. A
-- release that cannot be done clears the date and records the day it failed
-- and why, so the page can say so.
--
-- The database holds the shape:
--   • the four schedule columns are set together or not at all;
--   • only a draft carries a release date, and a request that leaves draft
--     loses its date in the same statement (BEFORE UPDATE trigger), so no
--     writer that opens or cancels a request has to remember to clear it;
--   • a failure is a day and a code from a closed list, both or neither.

ALTER TABLE "AuditEvidenceRequest"
    ADD COLUMN "releaseOn" DATE,
    ADD COLUMN "releaseNotifyByEmail" BOOLEAN,
    ADD COLUMN "releaseScheduledByUserId" TEXT,
    ADD COLUMN "releaseScheduledAt" TIMESTAMP(3),
    ADD COLUMN "releaseFailedOn" DATE,
    ADD COLUMN "releaseFailure" TEXT;

-- The trigger first, so the CHECK below never sees a request that left draft
-- still carrying its date.
CREATE OR REPLACE FUNCTION audit_evidence_request_release_leaves_with_draft() RETURNS trigger AS $$
BEGIN
    IF NEW."status" <> 'DRAFT' THEN
        NEW."releaseOn" := NULL;
        NEW."releaseNotifyByEmail" := NULL;
        NEW."releaseScheduledByUserId" := NULL;
        NEW."releaseScheduledAt" := NULL;
        NEW."releaseFailedOn" := NULL;
        NEW."releaseFailure" := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_evidence_request_release_leaves_with_draft
    BEFORE UPDATE ON "AuditEvidenceRequest"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_release_leaves_with_draft();

ALTER TABLE "AuditEvidenceRequest"
    ADD CONSTRAINT "AuditEvidenceRequest_release_whole" CHECK (
        ("releaseOn" IS NULL) = ("releaseNotifyByEmail" IS NULL)
        AND ("releaseOn" IS NULL) = ("releaseScheduledByUserId" IS NULL)
        AND ("releaseOn" IS NULL) = ("releaseScheduledAt" IS NULL)
    ),
    ADD CONSTRAINT "AuditEvidenceRequest_release_draft_only" CHECK (
        "releaseOn" IS NULL OR "status" = 'DRAFT'
    ),
    ADD CONSTRAINT "AuditEvidenceRequest_release_failure_shape" CHECK (
        ("releaseFailedOn" IS NULL) = ("releaseFailure" IS NULL)
        AND ("releaseFailure" IS NULL OR "releaseFailure" IN (
            'SCHEDULER_NOT_A_MEMBER',
            'SCHEDULER_NOT_ACTIVE',
            'SCHEDULER_MAY_NOT_OPEN',
            'NO_REQUESTEE',
            'PEOPLE_NOT_ELIGIBLE',
            'AUDIT_READ_ONLY'
        ))
    );

-- The release job reads the drafts due, across workspaces.
CREATE INDEX "AuditEvidenceRequest_release_due"
    ON "AuditEvidenceRequest" ("releaseOn") WHERE "releaseOn" IS NOT NULL;
