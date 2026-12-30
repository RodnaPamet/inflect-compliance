-- Infleqt Audit 7c: the calculations over whole lists, valuation the first of them.
--
-- Additive: three tables, columns that may be empty on the decisions and the sign-offs,
-- and what those two may be about, widened; an amount in a decision may be as large as
-- the difference it speaks of, which rewrites no row. The build before it runs unchanged on it:
-- it writes neither of the new sources, and reads each of them by its own.

-- AlterTable
ALTER TABLE "AuditInventoryDecision" ADD COLUMN     "resultOutcome" TEXT,
ADD COLUMN     "resultRank" INTEGER,
ADD COLUMN     "runId" TEXT,
ALTER COLUMN "about" SET DATA TYPE DECIMAL(50,6),
ALTER COLUMN "explained" SET DATA TYPE DECIMAL(50,6);

-- AlterTable
ALTER TABLE "AuditInventorySignOff" ADD COLUMN     "runId" TEXT;

-- CreateTable
CREATE TABLE "AuditInventoryRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "procedure" TEXT NOT NULL,
    "formulaVersion" INTEGER NOT NULL,
    "stockDatasetId" TEXT NOT NULL,
    "stockDatasetHash" TEXT NOT NULL,
    "asAtOn" DATE NOT NULL,
    "currency" CHAR(3),
    "countId" TEXT,
    "standsOn" VARCHAR(64),
    "parameters" JSONB NOT NULL,
    "figures" JSONB NOT NULL,
    "warnings" TEXT[],
    "setAsideAt" TIMESTAMP(3),
    "setAsideByUserId" TEXT,
    "setAsideCode" TEXT,
    "setAsideNote" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryRunSource" (
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "AuditInventoryRunSource_pkey" PRIMARY KEY ("tenantId","runId","datasetId","role")
);

-- CreateTable
CREATE TABLE "AuditInventoryResult" (
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "procedure" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "itemCode" TEXT,
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "quantity" DECIMAL(30,6),
    "value" DECIMAL(30,6),
    "signs" TEXT[],
    "whyNot" TEXT,
    "sellingWhyNot" TEXT,
    "purchaseWhyNot" TEXT,
    "netPrice" DECIMAL(50,6),
    "priceOn" DATE,
    "realisable" DECIMAL(50,6),
    "excess" DECIMAL(50,6),
    "laterPrice" DECIMAL(50,6),
    "laterPriceOn" DATE,
    "quantitySold" DECIMAL(30,6),
    "quantityReturned" DECIMAL(30,6),
    "quantityCancelled" DECIMAL(30,6),
    "priceCorrections" DECIMAL(50,6),
    "priceLow" DECIMAL(50,6),
    "priceHigh" DECIMAL(50,6),
    "purchaseCost" DECIMAL(50,6),
    "purchaseOn" DATE,
    "purchaseExcess" DECIMAL(50,6),
    "multiplied" DECIMAL(50,6),
    "priceInFile" DECIMAL(50,6),
    "laterPriceInFile" DECIMAL(50,6),
    "costInFile" DECIMAL(50,6),
    "costPieces" DECIMAL(30,6),
    "rowsCompared" INTEGER,
    "rowsQuantity" DECIMAL(50,6),
    "rowsUnitCost" DECIMAL(50,6),
    "rowsMultiplied" DECIMAL(50,6),
    "rowsAmount" DECIMAL(50,6),
    "rowsApart" DECIMAL(50,6),
    "lastOutOn" DATE,
    "lastMovementOn" DATE,
    "agedFromOn" DATE,
    "ageDays" INTEGER,
    "ageAtLeast" BOOLEAN,
    "receivedSince" DECIMAL(30,6),
    "issuedInYear" DECIMAL(30,6),
    "yearsOfStock" DECIMAL(50,6),
    "countLineId" TEXT,
    "movedQuantity" DECIMAL(30,6),
    "adjustedQuantity" DECIMAL(30,6),
    "atListDay" DECIMAL(30,6),
    "listQuantity" DECIMAL(30,6),
    "listValue" DECIMAL(30,6),
    "comparedBy" TEXT,

    CONSTRAINT "AuditInventoryResult_pkey" PRIMARY KEY ("tenantId","runId","outcome","rank")
);

-- CreateIndex
CREATE INDEX "AuditInventoryRun_tenantId_stockDatasetId_idx" ON "AuditInventoryRun"("tenantId", "stockDatasetId");

-- CreateIndex
CREATE INDEX "AuditInventoryRun_tenantId_countId_idx" ON "AuditInventoryRun"("tenantId", "countId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryRun_tenantId_id_key" ON "AuditInventoryRun"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryRun_tenantId_id_procedure_key" ON "AuditInventoryRun"("tenantId", "id", "procedure");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryRun_tenantId_auditId_number_key" ON "AuditInventoryRun"("tenantId", "auditId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryRun_tenantId_commandKey_key" ON "AuditInventoryRun"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventoryRunSource_tenantId_datasetId_idx" ON "AuditInventoryRunSource"("tenantId", "datasetId");

-- CreateIndex
CREATE INDEX "AuditInventoryResult_tenantId_runId_itemCode_idx" ON "AuditInventoryResult"("tenantId", "runId", "itemCode");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryDecision_tenantId_runId_resultOutcome_resultR_key" ON "AuditInventoryDecision"("tenantId", "runId", "resultOutcome", "resultRank", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventorySignOff_tenantId_runId_ordinal_key" ON "AuditInventorySignOff"("tenantId", "runId", "ordinal");

-- AddForeignKey
ALTER TABLE "AuditInventoryDecision" ADD CONSTRAINT "AuditInventoryDecision_tenantId_runId_resultOutcome_result_fkey" FOREIGN KEY ("tenantId", "runId", "resultOutcome", "resultRank") REFERENCES "AuditInventoryResult"("tenantId", "runId", "outcome", "rank") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventorySignOff" ADD CONSTRAINT "AuditInventorySignOff_tenantId_runId_fkey" FOREIGN KEY ("tenantId", "runId") REFERENCES "AuditInventoryRun"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryRun" ADD CONSTRAINT "AuditInventoryRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryRun" ADD CONSTRAINT "AuditInventoryRun_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryRun" ADD CONSTRAINT "AuditInventoryRun_tenantId_stockDatasetId_fkey" FOREIGN KEY ("tenantId", "stockDatasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "AuditInventoryRun" ADD CONSTRAINT "AuditInventoryRun_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryRunSource" ADD CONSTRAINT "AuditInventoryRunSource_tenantId_runId_fkey" FOREIGN KEY ("tenantId", "runId") REFERENCES "AuditInventoryRun"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryRunSource" ADD CONSTRAINT "AuditInventoryRunSource_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "AuditInventoryResult" ADD CONSTRAINT "AuditInventoryResult_tenantId_runId_procedure_fkey" FOREIGN KEY ("tenantId", "runId", "procedure") REFERENCES "AuditInventoryRun"("tenantId", "id", "procedure") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What a row may hold ───────────────────────────────────────────────────
-- The last line, not the first: the usecase asks each of these before it writes.

ALTER TABLE "AuditInventoryRun"
    ADD CONSTRAINT "AuditInventoryRun_procedure_known" CHECK ("procedure" IN ('VALUATION', 'AGEING', 'COUNT_COMPARISON')),
    ADD CONSTRAINT "AuditInventoryRun_order" CHECK ("number" >= 1 AND "formulaVersion" >= 1),
    ADD CONSTRAINT "AuditInventoryRun_count_shape" CHECK (
        ("procedure" = 'COUNT_COMPARISON') = ("countId" IS NOT NULL)
        AND ("countId" IS NULL) = ("standsOn" IS NULL)),
    -- What a list is carried at is compared in its own currency.
    ADD CONSTRAINT "AuditInventoryRun_currency_shape" CHECK ("procedure" <> 'VALUATION' OR "currency" IS NOT NULL),
    ADD CONSTRAINT "AuditInventoryRun_warnings_there" CHECK ("warnings" IS NOT NULL AND array_position("warnings", NULL) IS NULL),
    ADD CONSTRAINT "AuditInventoryRun_set_aside_shape" CHECK (
        ("setAsideAt" IS NULL) = ("setAsideByUserId" IS NULL)
        AND ("setAsideAt" IS NULL) = ("setAsideCode" IS NULL)
        AND ("setAsideAt" IS NOT NULL OR "setAsideNote" IS NULL)
        AND ("setAsideCode" IS NULL OR "setAsideCode" IN ('WRONG_DATA', 'WRONG_SETTINGS', 'OTHER_REASON'))
        AND (COALESCE("setAsideCode", '') <> 'OTHER_REASON' OR "setAsideNote" IS NOT NULL));

ALTER TABLE "AuditInventoryRunSource"
    ADD CONSTRAINT "AuditInventoryRunSource_role_known" CHECK ("role" IN ('PRICE', 'SALES', 'PURCHASES', 'MOVEMENTS'));

ALTER TABLE "AuditInventoryResult"
    -- Of its own procedure, which its key to the run holds equal to the run's.
    ADD CONSTRAINT "AuditInventoryResult_outcome_known" CHECK (
        CASE "procedure"
            WHEN 'VALUATION' THEN "outcome" IN ('ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY', 'MARKED', 'NOT_TESTED', 'NOT_COMPARED_WITH_PURCHASE')
            WHEN 'AGEING' THEN "outcome" IN ('OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED')
            WHEN 'COUNT_COMPARISON' THEN "outcome" IN ('SHORTAGE', 'SURPLUS', 'EQUAL', 'NOT_COMPARED')
            ELSE false END),
    ADD CONSTRAINT "AuditInventoryResult_rank_range" CHECK ("rank" BETWEEN 1 AND 10000),
    ADD CONSTRAINT "AuditInventoryResult_signs_there" CHECK ("signs" IS NOT NULL AND array_position("signs", NULL) IS NULL),
    -- What was not tested says why.
    ADD CONSTRAINT "AuditInventoryResult_why_not" CHECK (
        ("outcome" NOT IN ('NOT_TESTED', 'NOT_COMPARED') OR "whyNot" IS NOT NULL OR "sellingWhyNot" IS NOT NULL OR "purchaseWhyNot" IS NOT NULL)
        AND ("outcome" <> 'NOT_COMPARED_WITH_PURCHASE' OR "purchaseWhyNot" IS NOT NULL)),
    -- What was found says by how much.
    ADD CONSTRAINT "AuditInventoryResult_found_shape" CHECK (
        CASE "outcome"
            WHEN 'ABOVE_SELLING_PRICE' THEN COALESCE("excess", 0) > 0 AND "realisable" IS NOT NULL AND "sellingWhyNot" IS NULL
            WHEN 'ABOVE_LAST_PURCHASE' THEN COALESCE("purchaseExcess", 0) > 0 AND "purchaseWhyNot" IS NULL
            WHEN 'DOES_NOT_MULTIPLY' THEN COALESCE("multiplied", 0) <> 0 AND "rowsMultiplied" IS NOT NULL AND "rowsAmount" IS NOT NULL
            WHEN 'MARKED' THEN cardinality("signs") > 0
            ELSE true END);

-- ─── What a decision and a conclusion may be about, widened ────────────────
-- Each CHECK that listed the sources is written again with one more, and each
-- source has its own columns and leaves the others' empty.

ALTER TABLE "AuditInventoryDecision"
    DROP CONSTRAINT "AuditInventoryDecision_source_known",
    ADD CONSTRAINT "AuditInventoryDecision_source_known" CHECK ("source" IN ('COUNT_LINE', 'RESULT')),
    ADD CONSTRAINT "AuditInventoryDecision_result_shape" CHECK (
        ("source" = 'RESULT') = ("runId" IS NOT NULL)
        AND ("runId" IS NULL) = ("resultOutcome" IS NULL)
        AND ("runId" IS NULL) = ("resultRank" IS NULL)
        AND ("source" <> 'RESULT' OR ("countId" IS NULL AND "countLineId" IS NULL))),
    DROP CONSTRAINT "AuditInventoryDecision_code_known",
    ADD CONSTRAINT "AuditInventoryDecision_code_known" CHECK (
        CASE "source"
            WHEN 'COUNT_LINE' THEN "decisionCode" IN ('ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER')
            -- Of every procedure; which of them each one offers is the usecase's to say.
            WHEN 'RESULT' THEN "decisionCode" IN ('ERROR', 'PRICE_NOT_TYPICAL', 'OTHER_COSTS', 'WRITTEN_DOWN_ELSEWHERE', 'UNIT_DIFFERENCE', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'CORRECTED_AFTER_COUNT', 'OTHER')
            ELSE false END);

ALTER TABLE "AuditInventorySignOff"
    DROP CONSTRAINT "AuditInventorySignOff_source_known",
    ADD CONSTRAINT "AuditInventorySignOff_source_known" CHECK ("source" IN ('COUNT', 'RUN')),
    ADD CONSTRAINT "AuditInventorySignOff_run_shape" CHECK (
        ("source" = 'RUN') = ("runId" IS NOT NULL)
        AND ("source" <> 'RUN' OR ("countId" IS NULL AND ("step" = 'CONCLUDED') = ("figures" IS NOT NULL))));

-- ─── Added to, and set aside once ──────────────────────────────────────────

CREATE TRIGGER audit_inventory_set_aside BEFORE UPDATE ON "AuditInventoryRun"
    FOR EACH ROW WHEN (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL)
    EXECUTE FUNCTION audit_inventory_set_aside();
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryRun"
    FOR EACH ROW WHEN (NOT (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL))
    EXECUTE FUNCTION audit_inventory_added_only('setAsideNote');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryRunSource"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only();
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryResult"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only();

-- What a run read and found is added by the transaction that made the run, and by none
-- after it: a finished run is never added to. Its row carries who wrote it, and nothing
-- moves that on but setting it aside.
CREATE FUNCTION audit_inventory_run_is_whole() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM (SELECT DISTINCT "tenantId", "runId" FROM added) a
         WHERE NOT EXISTS (
            SELECT 1 FROM "AuditInventoryRun" r
             WHERE r."tenantId" = a."tenantId" AND r."id" = a."runId" AND r."setAsideAt" IS NULL AND r.xmin = pg_current_xact_id()::xid)) THEN
        RAISE EXCEPTION 'INVENTORY_RUN_IS_WHOLE: nothing is added to a finished calculation' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER audit_inventory_run_is_whole AFTER INSERT ON "AuditInventoryRunSource"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_inventory_run_is_whole();
CREATE TRIGGER audit_inventory_run_is_whole AFTER INSERT ON "AuditInventoryResult"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_inventory_run_is_whole();

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditInventoryRun', 'AuditInventoryRunSource', 'AuditInventoryResult'] LOOP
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
GRANT UPDATE ("setAsideAt", "setAsideByUserId", "setAsideCode", "setAsideNote") ON "AuditInventoryRun" TO app_user;
