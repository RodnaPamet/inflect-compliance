-- Infleqt Audit 7f, part 2: a link names a balance in the accounts or a document's check
-- of a cut-off test, as it names a count's line and a calculation's item. Each cascades
-- with what it names. The check gains the key such a link refers to. The table is new
-- (7e-2) and holds at most 5,000 rows a test, so the index is built here, not concurrently.
SET lock_timeout = '5s';

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCutoffCheck_tenantId_id_key" ON "AuditInventoryCutoffCheck"("tenantId", "id");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_ledgerBalanceId_idx" ON "AuditInventoryExceptionLink"("tenantId", "ledgerBalanceId");

-- CreateIndex
CREATE INDEX "AuditInventoryExceptionLink_tenantId_cutoffCheckId_idx" ON "AuditInventoryExceptionLink"("tenantId", "cutoffCheckId");

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_tenantId_ledgerBalanceId_fkey" FOREIGN KEY ("tenantId", "ledgerBalanceId") REFERENCES "AuditInventoryLedgerBalance"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryExceptionLink" ADD CONSTRAINT "AuditInventoryExceptionLink_tenantId_cutoffCheckId_fkey" FOREIGN KEY ("tenantId", "cutoffCheckId") REFERENCES "AuditInventoryCutoffCheck"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


RESET lock_timeout;
