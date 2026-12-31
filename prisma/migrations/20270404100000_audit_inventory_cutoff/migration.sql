-- Infleqt Audit 7e, part 2: the cut-off test.
--
-- Additive: two tables, a column that may be empty on the sign-offs, and what a sign-off
-- may be about, widened. The build before it runs unchanged on it: it writes no cut-off
-- test and reads no sign-off of one.
-- AlterTable
ALTER TABLE "AuditInventorySignOff" ADD COLUMN     "cutoffTestId" TEXT;

-- CreateTable
CREATE TABLE "AuditInventoryCutoffTest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "formulaVersion" INTEGER NOT NULL,
    "datasetId" TEXT NOT NULL,
    "datasetHash" TEXT NOT NULL,
    "currency" CHAR(3),
    "periodEndOn" DATE NOT NULL,
    "fromOn" DATE NOT NULL,
    "toOn" DATE NOT NULL,
    "countId" TEXT,
    "inScope" JSONB NOT NULL,
    "linesWithoutNumber" INTEGER NOT NULL,
    "linesWithoutNumberValue" DECIMAL(30,6),
    "lastDayInFile" DATE,
    "warnings" TEXT[],
    "setAsideAt" TIMESTAMP(3),
    "setAsideByUserId" TEXT,
    "setAsideCode" TEXT,
    "setAsideNote" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCutoffTest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryCutoffCheck" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "testId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "docNo" VARCHAR(100) NOT NULL,
    "flow" TEXT NOT NULL,
    "bookedOn" DATE,
    "lineCount" INTEGER,
    "bookedValue" DECIMAL(30,6),
    "wrongValue" DECIMAL(30,6),
    "severalDocuments" BOOLEAN NOT NULL DEFAULT false,
    "movedOn" DATE,
    "notProduced" BOOLEAN NOT NULL DEFAULT false,
    "cutoffNote" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCutoffCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditInventoryCutoffTest_tenantId_datasetId_idx" ON "AuditInventoryCutoffTest"("tenantId", "datasetId");

-- CreateIndex
CREATE INDEX "AuditInventoryCutoffTest_tenantId_countId_idx" ON "AuditInventoryCutoffTest"("tenantId", "countId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCutoffTest_tenantId_id_key" ON "AuditInventoryCutoffTest"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCutoffTest_tenantId_auditId_number_key" ON "AuditInventoryCutoffTest"("tenantId", "auditId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCutoffTest_tenantId_commandKey_key" ON "AuditInventoryCutoffTest"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventoryCutoffCheck_tenantId_testId_docNo_idx" ON "AuditInventoryCutoffCheck"("tenantId", "testId", "docNo");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCutoffCheck_tenantId_commandKey_key" ON "AuditInventoryCutoffCheck"("tenantId", "commandKey");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventorySignOff_tenantId_cutoffTestId_ordinal_key" ON "AuditInventorySignOff"("tenantId", "cutoffTestId", "ordinal");

-- AddForeignKey
ALTER TABLE "AuditInventorySignOff" ADD CONSTRAINT "AuditInventorySignOff_tenantId_cutoffTestId_fkey" FOREIGN KEY ("tenantId", "cutoffTestId") REFERENCES "AuditInventoryCutoffTest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffTest" ADD CONSTRAINT "AuditInventoryCutoffTest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffTest" ADD CONSTRAINT "AuditInventoryCutoffTest_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffTest" ADD CONSTRAINT "AuditInventoryCutoffTest_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffTest" ADD CONSTRAINT "AuditInventoryCutoffTest_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffCheck" ADD CONSTRAINT "AuditInventoryCutoffCheck_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCutoffCheck" ADD CONSTRAINT "AuditInventoryCutoffCheck_tenantId_testId_fkey" FOREIGN KEY ("tenantId", "testId") REFERENCES "AuditInventoryCutoffTest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One check of each document and ordinal, a document nobody booked included, so NULLs
-- must collide (Prisma declares the index; it cannot say NULLS NOT DISTINCT).
CREATE UNIQUE INDEX "AuditInventoryCutoffCheck_document_ordinal_key" ON "AuditInventoryCutoffCheck"("tenantId", "testId", "docNo", "flow", "bookedOn", "ordinal") NULLS NOT DISTINCT;

-- ─── What a row may hold ───────────────────────────────────────────────────
-- The last line, not the first: the usecase asks each of these before it writes.

ALTER TABLE "AuditInventoryCutoffTest"
    ADD CONSTRAINT "AuditInventoryCutoffTest_order" CHECK ("number" >= 1 AND "formulaVersion" >= 1 AND "linesWithoutNumber" >= 0),
    ADD CONSTRAINT "AuditInventoryCutoffTest_window" CHECK ("fromOn" <= "periodEndOn" AND "periodEndOn" < "toOn"),
    ADD CONSTRAINT "AuditInventoryCutoffTest_without_number_value" CHECK ("linesWithoutNumberValue" IS NULL OR "linesWithoutNumberValue" >= 0),
    ADD CONSTRAINT "AuditInventoryCutoffTest_warnings_there" CHECK ("warnings" IS NOT NULL AND array_position("warnings", NULL) IS NULL),
    ADD CONSTRAINT "AuditInventoryCutoffTest_set_aside_shape" CHECK (
        ("setAsideAt" IS NULL) = ("setAsideByUserId" IS NULL)
        AND ("setAsideAt" IS NULL) = ("setAsideCode" IS NULL)
        AND ("setAsideAt" IS NOT NULL OR "setAsideNote" IS NULL)
        AND ("setAsideCode" IS NULL OR "setAsideCode" IN ('WRONG_DATA', 'WRONG_SETTINGS', 'OTHER_REASON'))
        AND (COALESCE("setAsideCode", '') <> 'OTHER_REASON' OR "setAsideNote" IS NOT NULL));

ALTER TABLE "AuditInventoryCutoffCheck"
    ADD CONSTRAINT "AuditInventoryCutoffCheck_flow_known" CHECK ("flow" IN ('IN', 'OUT')),
    ADD CONSTRAINT "AuditInventoryCutoffCheck_order" CHECK ("ordinal" >= 1),
    -- What was booked comes with its lines; what was not booked has none, and is one document.
    ADD CONSTRAINT "AuditInventoryCutoffCheck_booked_shape" CHECK (
        ("bookedOn" IS NULL) = ("lineCount" IS NULL)
        AND ("lineCount" IS NULL OR "lineCount" >= 1)
        AND ("bookedOn" IS NOT NULL OR ("bookedValue" IS NULL AND NOT "severalDocuments"))),
    ADD CONSTRAINT "AuditInventoryCutoffCheck_wrong_value" CHECK ("wrongValue" IS NULL OR "wrongValue" > 0),
    -- A paper not produced moved on no day it shows.
    ADD CONSTRAINT "AuditInventoryCutoffCheck_moved_shape" CHECK ("notProduced" = ("movedOn" IS NULL));

-- ─── What a conclusion may be about, widened ───────────────────────────────

ALTER TABLE "AuditInventorySignOff"
    DROP CONSTRAINT "AuditInventorySignOff_source_known",
    ADD CONSTRAINT "AuditInventorySignOff_source_known" CHECK ("source" IN ('COUNT', 'RUN', 'CUTOFF')),
    ADD CONSTRAINT "AuditInventorySignOff_cutoff_shape" CHECK (
        ("source" = 'CUTOFF') = ("cutoffTestId" IS NOT NULL)
        AND ("source" <> 'CUTOFF' OR ("countId" IS NULL AND "runId" IS NULL AND ("step" = 'CONCLUDED') = ("figures" IS NOT NULL))));

-- ─── Added to, and set aside once ──────────────────────────────────────────

CREATE TRIGGER audit_inventory_set_aside BEFORE UPDATE ON "AuditInventoryCutoffTest"
    FOR EACH ROW WHEN (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL)
    EXECUTE FUNCTION audit_inventory_set_aside();
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCutoffTest"
    FOR EACH ROW WHEN (NOT (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL))
    EXECUTE FUNCTION audit_inventory_added_only('setAsideNote');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCutoffCheck"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('cutoffNote');

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditInventoryCutoffTest', 'AuditInventoryCutoffCheck'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        -- The default privileges grant everything, so it is taken back by name.
        EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END LOOP;
END $$;
-- To set one aside.
GRANT UPDATE ("setAsideAt", "setAsideByUserId", "setAsideCode", "setAsideNote") ON "AuditInventoryCutoffTest" TO app_user;
