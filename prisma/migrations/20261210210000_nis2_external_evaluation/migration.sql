-- NIS2 external assessment, step 2b (#6288, epic #6286): evaluation runs.
--
-- An evaluation run reads, domain by domain, the passages of an external
-- assessment closest to each of the 116 gap questions and asks Claude for a
-- verdict per question with citations (owner decisions 1, 3 and 4 of #6286,
-- and the model chosen on 2026-12-10). Every verdict is a draft an assessor
-- confirms in step 3. Two new tables, tenant-scoped, RLS like every other;
-- every model-written column is encrypted (Epic B).

-- CreateTable
CREATE TABLE "Nis2ExternalEvaluationRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "statusReason" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "embeddingModel" TEXT,
    "requestedById" TEXT,
    "domainsTotal" INTEGER NOT NULL DEFAULT 0,
    "domainsDone" INTEGER NOT NULL DEFAULT 0,
    "filesRead" INTEGER NOT NULL DEFAULT 0,
    "passagesSent" INTEGER NOT NULL DEFAULT 0,
    "tokensIn" INTEGER NOT NULL DEFAULT 0,
    "tokensOut" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Nis2ExternalEvaluationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Nis2ExternalEvaluationItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "domainId" INTEGER NOT NULL,
    "verdict" TEXT NOT NULL,
    "verdictReason" TEXT,
    "modelVerdict" TEXT,
    "rationale" TEXT,
    "gap" TEXT,
    "remediation" TEXT,
    "citations" TEXT,
    "citationsDropped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Nis2ExternalEvaluationItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Nis2ExternalEvaluationRun_id_tenantId_key" ON "Nis2ExternalEvaluationRun"("id", "tenantId");
CREATE INDEX "Nis2ExternalEvaluationRun_tenantId_assessmentId_createdAt_idx" ON "Nis2ExternalEvaluationRun"("tenantId", "assessmentId", "createdAt");
CREATE UNIQUE INDEX "Nis2ExternalEvaluationItem_runId_questionId_key" ON "Nis2ExternalEvaluationItem"("runId", "questionId");
CREATE INDEX "Nis2ExternalEvaluationItem_tenantId_runId_idx" ON "Nis2ExternalEvaluationItem"("tenantId", "runId");

ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_assessmentId_tenantId_fkey" FOREIGN KEY ("assessmentId", "tenantId") REFERENCES "Nis2ExternalAssessment"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Nis2ExternalEvaluationItem" ADD CONSTRAINT "Nis2ExternalEvaluationItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Nis2ExternalEvaluationItem" ADD CONSTRAINT "Nis2ExternalEvaluationItem_runId_tenantId_fkey" FOREIGN KEY ("runId", "tenantId") REFERENCES "Nis2ExternalEvaluationRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed sets: a state or verdict the code does not know would read as
-- neither done nor failed, or as neither met nor not.
ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_status_check"
    CHECK ("status" IN ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED'));
-- A failed or partial run names why; a queued, running or completed one does not.
ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_reason_check"
    CHECK (("status" IN ('FAILED', 'PARTIAL')) = ("statusReason" IS NOT NULL));
ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_progress_check"
    CHECK ("domainsDone" >= 0 AND "domainsDone" <= "domainsTotal");
-- Zero is never complete: a completed run assessed at least one domain.
ALTER TABLE "Nis2ExternalEvaluationRun" ADD CONSTRAINT "Nis2ExternalEvaluationRun_completed_check"
    CHECK ("status" <> 'COMPLETED' OR ("domainsTotal" > 0 AND "domainsDone" = "domainsTotal"));
ALTER TABLE "Nis2ExternalEvaluationItem" ADD CONSTRAINT "Nis2ExternalEvaluationItem_verdict_check"
    CHECK ("verdict" IN ('MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE', 'NOT_ASSESSED'));
-- NOT_ASSESSED always names why.
ALTER TABLE "Nis2ExternalEvaluationItem" ADD CONSTRAINT "Nis2ExternalEvaluationItem_not_assessed_reason"
    CHECK ("verdict" <> 'NOT_ASSESSED' OR "verdictReason" IS NOT NULL);
ALTER TABLE "Nis2ExternalEvaluationItem" ADD CONSTRAINT "Nis2ExternalEvaluationItem_dropped_check"
    CHECK ("citationsDropped" >= 0);

GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalEvaluationRun" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Nis2ExternalEvaluationItem" TO app_user;

ALTER TABLE "Nis2ExternalEvaluationRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalEvaluationRun" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalEvaluationRun";
CREATE POLICY tenant_isolation ON "Nis2ExternalEvaluationRun"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalEvaluationRun";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalEvaluationRun"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalEvaluationRun";
CREATE POLICY superuser_bypass ON "Nis2ExternalEvaluationRun"
    USING (current_setting('role') != 'app_user');

ALTER TABLE "Nis2ExternalEvaluationItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nis2ExternalEvaluationItem" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Nis2ExternalEvaluationItem";
CREATE POLICY tenant_isolation ON "Nis2ExternalEvaluationItem"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Nis2ExternalEvaluationItem";
CREATE POLICY tenant_isolation_insert ON "Nis2ExternalEvaluationItem"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Nis2ExternalEvaluationItem";
CREATE POLICY superuser_bypass ON "Nis2ExternalEvaluationItem"
    USING (current_setting('role') != 'app_user');

-- At most one live run per assessment, held by the database: two clicks at
-- once insert one run and the other is refused (P2002, mapped to a 409).
-- Partial, so Prisma cannot express it; it lives here only.
CREATE UNIQUE INDEX "Nis2ExternalEvaluationRun_one_live_per_assessment"
    ON "Nis2ExternalEvaluationRun"("tenantId", "assessmentId")
    WHERE "status" IN ('QUEUED', 'RUNNING');
