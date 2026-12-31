-- Infleqt Audit 7f, part 1: an exception of the inventory work raised as a finding or
-- asked of the client. One row per exception, written in the finding's or the
-- request's own transaction. Only added; nothing is backfilled.
SET lock_timeout = '5s';


-- CreateTable
CREATE TABLE "AuditInventoryExceptionLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "countId" TEXT,
    "countLineId" TEXT,
    "runId" TEXT,
    "resultOutcome" TEXT,
    "resultRank" INTEGER,
    "ledgerBalanceId" TEXT,
    "cutoffCheckId" TEXT,
    "datasetId" TEXT,
    "itemCode" TEXT,
    "docNo" TEXT,
    "findingId" TEXT,
    "requestId" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryExceptionLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_findingId_idx" ON "AuditInventoryExceptionLink"("tenantId", "findingId");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_requestId_idx" ON "AuditInventoryExceptionLink"("tenantId", "requestId");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_auditId_itemCode_idx" ON "AuditInventoryExceptionLink"("tenantId", "auditId", "itemCode");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_countId_countLineId_idx" ON "AuditInventoryExceptionLink"("tenantId", "countId", "countLineId");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_runId_resultOutcome_re_idx" ON "AuditInventoryExceptionLink"("tenantId", "runId", "resultOutcome", "resultRank");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_commandKey_idx" ON "AuditInventoryExceptionLink"("tenantId", "commandKey");

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_tenantId_countId_countLineId_fkey" FOREIGN KEY ("tenantId", "countId", "countLineId") REFERENCES "AuditInventoryCountLine"("tenantId", "countId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_tenantId_runId_resultOutcome_r_fkey" FOREIGN KEY ("tenantId", "runId", "resultOutcome", "resultRank") REFERENCES "AuditInventoryResult"("tenantId", "runId", "outcome", "rank") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_findingId_tenantId_fkey" FOREIGN KEY ("findingId", "tenantId") REFERENCES "Finding"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What a row may hold ───────────────────────────────────────────────────
-- The last line, not the first: the usecase asks each of these before it writes.

ALTER TABLE "AuditInventoryExceptionLink"
    ADD CONSTRAINT "AuditInventoryExceptionLink_source_known"
        CHECK ("source" IN ('ITEM', 'LEDGER', 'COUNT_LINE', 'RESULT', 'CUTOFF')),
    -- A finding or a request, never both and never neither.
    ADD CONSTRAINT "AuditInventoryExceptionLink_one_follow_up"
        CHECK (("findingId" IS NULL) <> ("requestId" IS NULL)),
    -- Each source names exactly what it is about.
    ADD CONSTRAINT "AuditInventoryExceptionLink_source_shape" CHECK (
        ("source" = 'COUNT_LINE') = ("countLineId" IS NOT NULL)
        AND ("countLineId" IS NULL) = ("countId" IS NULL)
        AND ("source" = 'RESULT') = ("runId" IS NOT NULL)
        AND ("runId" IS NULL) = ("resultOutcome" IS NULL)
        AND ("runId" IS NULL) = ("resultRank" IS NULL)
        AND ("source" = 'LEDGER') = ("ledgerBalanceId" IS NOT NULL)
        AND ("source" = 'CUTOFF') = ("cutoffCheckId" IS NOT NULL)
        AND ("source" <> 'ITEM' OR ("datasetId" IS NOT NULL AND "itemCode" IS NOT NULL)));

-- ─── Only added ────────────────────────────────────────────────────────────

CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryExceptionLink"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only();

ALTER TABLE "AuditInventoryExceptionLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditInventoryExceptionLink" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AuditInventoryExceptionLink" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "AuditInventoryExceptionLink" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "AuditInventoryExceptionLink" USING (current_setting('role') != 'app_user');
-- The default privileges grant everything, so it is taken back by name.
REVOKE ALL ON "AuditInventoryExceptionLink" FROM app_user;
GRANT SELECT, INSERT ON "AuditInventoryExceptionLink" TO app_user;

RESET lock_timeout;
