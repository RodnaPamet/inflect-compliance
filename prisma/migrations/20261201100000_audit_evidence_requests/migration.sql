-- Auditor step 9 (#6038; owner decisions 2026-12-01) — evidence requests
-- ("provided by client"): one request list per audit, numbered per audit.
--
-- The auditor side (requesters: the creator plus up to four more, each holding
-- audit fieldwork) opens, edits, accepts, returns, reopens and cancels; the
-- client side (requestees: one to five members who can upload evidence) links
-- evidence and submits. The only writer is
-- src/app-layer/usecases/audit-evidence-requests.ts; the rules below hold for
-- every writer.
--
-- ROLLING-DEPLOY SAFETY. Additive only: a new enum type, five new tables, and
-- a new nullable column on "Comment" whose CHECK and trigger are recreated to
-- count it. No existing row changes: every existing comment has exactly one of
-- the first four targets set and NULL in the fifth.

-- CreateEnum
CREATE TYPE "AuditEvidenceRequestStatus" AS ENUM ('DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED');

-- AlterTable — a comment may be on an evidence request (fifth target).
ALTER TABLE "Comment" ADD COLUMN "evidenceRequestId" TEXT;


-- CreateTable
CREATE TABLE "AuditEvidenceRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "controlId" TEXT,
    "auditChecklistItemId" TEXT,
    "dueDate" TIMESTAMP(3),
    "status" "AuditEvidenceRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3),
    "openedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "submittedByUserId" TEXT,
    "responseNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "returnReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditEvidenceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvidenceRequestRequester" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestRequester_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvidenceRequestRequestee" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestRequestee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvidenceRequestEvidence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "linkedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvidenceRequestEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvidenceRequestSequence" (
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AuditEvidenceRequestSequence_pkey" PRIMARY KEY ("tenantId","auditId")
);

-- CreateIndex
CREATE INDEX "AuditEvidenceRequest_tenantId_status_dueDate_idx" ON "AuditEvidenceRequest"("tenantId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequest_tenantId_controlId_idx" ON "AuditEvidenceRequest"("tenantId", "controlId");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequest_tenantId_auditChecklistItemId_idx" ON "AuditEvidenceRequest"("tenantId", "auditChecklistItemId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequest_id_tenantId_key" ON "AuditEvidenceRequest"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequest_tenantId_auditId_number_key" ON "AuditEvidenceRequest"("tenantId", "auditId", "number");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestRequester_tenantId_userId_idx" ON "AuditEvidenceRequestRequester"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequestRequester_tenantId_requestId_userId_key" ON "AuditEvidenceRequestRequester"("tenantId", "requestId", "userId");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestRequestee_tenantId_userId_idx" ON "AuditEvidenceRequestRequestee"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequestRequestee_tenantId_requestId_userId_key" ON "AuditEvidenceRequestRequestee"("tenantId", "requestId", "userId");

-- CreateIndex
CREATE INDEX "AuditEvidenceRequestEvidence_tenantId_evidenceId_idx" ON "AuditEvidenceRequestEvidence"("tenantId", "evidenceId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequestEvidence_tenantId_requestId_evidenceId_key" ON "AuditEvidenceRequestEvidence"("tenantId", "requestId", "evidenceId");

-- CreateIndex
CREATE INDEX "Comment_tenantId_evidenceRequestId_createdAt_idx" ON "Comment"("tenantId", "evidenceRequestId", "createdAt");


-- AddForeignKey
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_controlId_tenantId_fkey" FOREIGN KEY ("controlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE SET NULL ("controlId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_auditChecklistItemId_tenantId_fkey" FOREIGN KEY ("auditChecklistItemId", "tenantId") REFERENCES "AuditChecklistItem"("id", "tenantId") ON DELETE SET NULL ("auditChecklistItemId") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestRequester" ADD CONSTRAINT "AuditEvidenceRequestRequester_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestRequester" ADD CONSTRAINT "AuditEvidenceRequestRequester_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestRequestee" ADD CONSTRAINT "AuditEvidenceRequestRequestee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestRequestee" ADD CONSTRAINT "AuditEvidenceRequestRequestee_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestEvidence" ADD CONSTRAINT "AuditEvidenceRequestEvidence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestEvidence" ADD CONSTRAINT "AuditEvidenceRequestEvidence_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestEvidence" ADD CONSTRAINT "AuditEvidenceRequestEvidence_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvidenceRequestSequence" ADD CONSTRAINT "AuditEvidenceRequestSequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_evidenceRequestId_tenantId_fkey" FOREIGN KEY ("evidenceRequestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
-- The shape of a request
-- ═══════════════════════════════════════════════════════════════════
-- A number is positive; each status carries the stamps that put it there; a
-- returned request says why; the person who accepts is never the person who
-- submitted. NULL-ness only on the encrypted columns (description,
-- responseNote, returnReason): they are ciphertext at rest.
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_number_positive"
    CHECK ("number" > 0);
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_opened_shape"
    CHECK (("openedAt" IS NULL) = ("openedByUserId" IS NULL)
       AND ("status" <> 'DRAFT' OR "openedAt" IS NULL)
       AND ("status" IN ('DRAFT', 'CANCELLED') OR "openedAt" IS NOT NULL));
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_submitted_shape"
    CHECK (("status" NOT IN ('SUBMITTED', 'ACCEPTED') OR ("submittedAt" IS NOT NULL AND "submittedByUserId" IS NOT NULL))
       AND ("submittedAt" IS NULL) = ("submittedByUserId" IS NULL));
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_returned_has_reason"
    CHECK ("status" <> 'RETURNED' OR "returnReason" IS NOT NULL);
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_accepted_shape"
    CHECK ("status" <> 'ACCEPTED' OR ("decidedAt" IS NOT NULL AND "decidedByUserId" IS NOT NULL));
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_acceptor_not_submitter"
    CHECK ("status" <> 'ACCEPTED' OR "decidedByUserId" IS DISTINCT FROM "submittedByUserId");
ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_cancelled_shape"
    CHECK (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL) AND ("cancelledAt" IS NULL) = ("cancelledByUserId" IS NULL));

-- The audit, the number and the creator never change.
CREATE OR REPLACE FUNCTION audit_evidence_request_frozen() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."auditId" IS DISTINCT FROM OLD."auditId"
       OR NEW."number" IS DISTINCT FROM OLD."number"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_IMMUTABLE: a request''s audit, number and creator never change'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_frozen ON "AuditEvidenceRequest";
CREATE TRIGGER audit_evidence_request_frozen
    BEFORE UPDATE ON "AuditEvidenceRequest"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_frozen();

-- ═══════════════════════════════════════════════════════════════════
-- The people on a request: at most five a side, nobody on both sides
-- ═══════════════════════════════════════════════════════════════════
-- Serialised per request with an advisory lock, so two inserts at once cannot
-- each count four and both commit a sixth.
CREATE OR REPLACE FUNCTION audit_evidence_request_people() RETURNS trigger AS $$
DECLARE
    same_side INT;
    other_side INT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('evidence-request-people:' || NEW."requestId"));
    IF TG_TABLE_NAME = 'AuditEvidenceRequestRequester' THEN
        SELECT count(*) INTO same_side FROM "AuditEvidenceRequestRequester"
         WHERE "requestId" = NEW."requestId" AND "tenantId" = NEW."tenantId" AND "id" <> NEW."id";
        SELECT count(*) INTO other_side FROM "AuditEvidenceRequestRequestee"
         WHERE "requestId" = NEW."requestId" AND "tenantId" = NEW."tenantId" AND "userId" = NEW."userId";
    ELSE
        SELECT count(*) INTO same_side FROM "AuditEvidenceRequestRequestee"
         WHERE "requestId" = NEW."requestId" AND "tenantId" = NEW."tenantId" AND "id" <> NEW."id";
        SELECT count(*) INTO other_side FROM "AuditEvidenceRequestRequester"
         WHERE "requestId" = NEW."requestId" AND "tenantId" = NEW."tenantId" AND "userId" = NEW."userId";
    END IF;
    IF same_side >= 5 THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_PEOPLE_LIMIT: at most five people on each side of a request'
            USING ERRCODE = 'P0001';
    END IF;
    IF other_side > 0 THEN
        RAISE EXCEPTION 'EVIDENCE_REQUEST_BOTH_SIDES: a person is a requester or a requestee of a request, never both'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_evidence_request_requester_people ON "AuditEvidenceRequestRequester";
CREATE TRIGGER audit_evidence_request_requester_people
    BEFORE INSERT OR UPDATE ON "AuditEvidenceRequestRequester"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_people();

DROP TRIGGER IF EXISTS audit_evidence_request_requestee_people ON "AuditEvidenceRequestRequestee";
CREATE TRIGGER audit_evidence_request_requestee_people
    BEFORE INSERT OR UPDATE ON "AuditEvidenceRequestRequestee"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_people();

-- ═══════════════════════════════════════════════════════════════════
-- Comment: the fifth target
-- ═══════════════════════════════════════════════════════════════════
ALTER TABLE "Comment" DROP CONSTRAINT "Comment_exactly_one_target";
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_exactly_one_target"
    CHECK (num_nonnulls("controlId", "evidenceId", "findingId", "auditChecklistItemId", "evidenceRequestId") = 1);

CREATE OR REPLACE FUNCTION comment_reply_shape() RETURNS trigger AS $$
DECLARE
    parent_row "Comment"%ROWTYPE;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
           OR NEW."parentId" IS DISTINCT FROM OLD."parentId"
           OR NEW."authorUserId" IS DISTINCT FROM OLD."authorUserId"
           OR NEW."controlId" IS DISTINCT FROM OLD."controlId"
           OR NEW."evidenceId" IS DISTINCT FROM OLD."evidenceId"
           OR NEW."findingId" IS DISTINCT FROM OLD."findingId"
           OR NEW."auditChecklistItemId" IS DISTINCT FROM OLD."auditChecklistItemId"
           OR NEW."evidenceRequestId" IS DISTINCT FROM OLD."evidenceRequestId" THEN
            RAISE EXCEPTION 'COMMENT_IMMUTABLE: a comment''s item, thread, author and tenant never change'
                USING ERRCODE = 'P0001';
        END IF;
        IF OLD."removedAt" IS NOT NULL AND NEW."removedAt" IS NULL THEN
            RAISE EXCEPTION 'COMMENT_REMOVAL_FINAL: a removed comment is never restored'
                USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."parentId" IS NOT NULL THEN
        SELECT * INTO parent_row FROM "Comment"
         WHERE "id" = NEW."parentId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMENT_PARENT_MISSING: a reply names a comment of its own tenant'
                USING ERRCODE = 'P0001';
        END IF;
        IF parent_row."parentId" IS NOT NULL THEN
            RAISE EXCEPTION 'COMMENT_REPLY_DEPTH: a reply answers a top-level comment, one level deep'
                USING ERRCODE = 'P0001';
        END IF;
        IF parent_row."controlId" IS DISTINCT FROM NEW."controlId"
           OR parent_row."evidenceId" IS DISTINCT FROM NEW."evidenceId"
           OR parent_row."findingId" IS DISTINCT FROM NEW."findingId"
           OR parent_row."auditChecklistItemId" IS DISTINCT FROM NEW."auditChecklistItemId"
           OR parent_row."evidenceRequestId" IS DISTINCT FROM NEW."evidenceRequestId" THEN
            RAISE EXCEPTION 'COMMENT_REPLY_TARGET: a reply is on the same item as its thread'
                USING ERRCODE = 'P0001';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ═══════════════════════════════════════════════════════════════════
-- Row-level security: the canonical triple, on each new table
-- ═══════════════════════════════════════════════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequest" TO app_user;
ALTER TABLE "AuditEvidenceRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequest" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequest";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequest"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequest";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequest"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequest";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequest"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestRequester" TO app_user;
ALTER TABLE "AuditEvidenceRequestRequester" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestRequester" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestRequester";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestRequester"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestRequester";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestRequester"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestRequester";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestRequester"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestRequestee" TO app_user;
ALTER TABLE "AuditEvidenceRequestRequestee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestRequestee" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestRequestee";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestRequestee"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestRequestee";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestRequestee"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestRequestee";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestRequestee"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestEvidence" TO app_user;
ALTER TABLE "AuditEvidenceRequestEvidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestEvidence" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestEvidence";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestEvidence"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestEvidence";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestEvidence"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestEvidence";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestEvidence"
    USING (current_setting('role') != 'app_user');

GRANT SELECT, INSERT, UPDATE, DELETE ON "AuditEvidenceRequestSequence" TO app_user;
ALTER TABLE "AuditEvidenceRequestSequence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvidenceRequestSequence" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AuditEvidenceRequestSequence";
CREATE POLICY tenant_isolation ON "AuditEvidenceRequestSequence"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AuditEvidenceRequestSequence";
CREATE POLICY tenant_isolation_insert ON "AuditEvidenceRequestSequence"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AuditEvidenceRequestSequence";
CREATE POLICY superuser_bypass ON "AuditEvidenceRequestSequence"
    USING (current_setting('role') != 'app_user');
