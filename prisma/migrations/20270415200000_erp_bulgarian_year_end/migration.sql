-- A Bulgarian company's year end (Inflect Business P35).
--
-- The national statistics' activity report with its incoming number, the
-- yearly inventory count, the owner's decision on the result, and what the
-- corporate tax return asks about the company. A filed report's number is
-- never changed, and only one report of a year is the filed one.

-- ─── Assets: a tax rate above the category's, and how long it runs ─────────
ALTER TABLE "FixedAssetSchedule" ADD COLUMN "taxRegime" TEXT, ADD COLUMN "rateThroughPeriod" TEXT, ADD COLUMN "laterRateBp" INTEGER;
ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_regime" CHECK (
        ("taxRegime" IS NULL OR ("schedulePurpose" = 'TAX' AND "taxRegime" IN ('ORDINARY', 'AI_DOUBLE', 'ELECTRIC_CAR')))
    AND (("rateThroughPeriod" IS NULL) = ("laterRateBp" IS NULL))
    AND ("rateThroughPeriod" IS NULL OR ("taxRegime" IS NOT DISTINCT FROM 'AI_DOUBLE' AND "rateThroughPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
         AND "rateThroughPeriod" >= "firstPeriod" AND "laterRateBp" BETWEEN 1 AND "annualRateBp"))) NOT VALID;
ALTER TABLE "FixedAssetSchedule" VALIDATE CONSTRAINT "FixedAssetSchedule_regime";

-- ─── The tax on expenses, and the return's own file ────────────────────────
ALTER TABLE "ErpCitEntry" DROP CONSTRAINT "ErpCitEntry_shape";
ALTER TABLE "ErpCitEntry" ADD CONSTRAINT "ErpCitEntry_shape" CHECK (
    "taxYear" BETWEEN 2000 AND 2199 AND "version" >= 1 AND ("amountMinor" > 0 OR ("amountMinor" = 0 AND "entryKind" = 'ADJUSTMENT' AND "entryCode" = '1500'))
    AND "entryStatus" IN ('ACTIVE', 'REMOVED') AND (("entryStatus" = 'REMOVED') = ("removedByUserId" IS NOT NULL AND "removedAt" IS NOT NULL))
    AND ("proofSha256" IS NULL OR "proofSha256" ~ '^[0-9a-f]{64}$')
    AND (("entryKind" = 'ADJUSTMENT' AND "entryCode" ~ '^[0-9]{4,5}$' AND "usedMinor" IS NULL AND "occurredOn" IS NULL AND "citExplanation" IS NOT NULL)
      OR ("entryKind" = 'LOSS' AND "entryCode" ~ '^[0-9]{4}$' AND "entryCode"::int < "taxYear" AND "usedMinor" IS NOT NULL AND "usedMinor" BETWEEN 0 AND "amountMinor" AND "occurredOn" IS NULL)
      OR ("entryKind" = 'EXPENSE_TAX' AND "entryCode" IN ('REPRESENTATION', 'SOCIAL_IN_KIND', 'PRIVATE_USE') AND "usedMinor" IS NOT NULL AND "usedMinor" BETWEEN 0 AND "amountMinor"
          AND "occurredOn" IS NULL)
      OR ("entryKind" = 'ADVANCE' AND "entryCode" ~ '^(0[1-9]|1[0-2])$' AND "usedMinor" IS NULL AND "occurredOn" IS NOT NULL))
) NOT VALID;
ALTER TABLE "ErpCitEntry" VALIDATE CONSTRAINT "ErpCitEntry_shape";
ALTER TABLE "ErpFilingPacketPart" DROP CONSTRAINT "ErpFilingPacketPart_shape";
ALTER TABLE "ErpFilingPacketPart" ADD CONSTRAINT "ErpFilingPacketPart_shape" CHECK (
    "partKind" IN ('SAFT_XML', 'CIT_SCHEDULE', 'CIT_SCHEDULE_CSV', 'CIT_RETURN_XML') AND "partNo" >= 1 AND "partSha256" ~ '^[0-9a-f]{64}$'
    AND "byteLength" >= 0 AND "recordCount" >= 0
) NOT VALID;
ALTER TABLE "ErpFilingPacketPart" VALIDATE CONSTRAINT "ErpFilingPacketPart_shape";

-- ─── Tables ────────────────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "ErpActivityReport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "reportKind" TEXT NOT NULL,
    "formVersion" TEXT,
    "setId" TEXT,
    "setHash" TEXT,
    "statedFiguresJson" JSONB,
    "worksheetJson" JSONB,
    "worksheetHash" TEXT,
    "reportFindingsJson" JSONB,
    "blockerCount" INTEGER NOT NULL DEFAULT 0,
    "reportStatus" TEXT NOT NULL,
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "incomingNumber" TEXT,
    "filedOn" DATE,
    "filedByUserId" TEXT,
    "proofRef" TEXT,
    "proofSha256" TEXT,
    "correctsReportId" TEXT,
    "correctionRequiredAt" TIMESTAMP(3),
    "keptCode" TEXT,
    "keptByUserId" TEXT,
    "keptAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpActivityReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpYearInventory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "inventoryKind" TEXT NOT NULL,
    "countedOn" DATE,
    "countAreasJson" JSONB,
    "netSalesMinor" TEXT,
    "proofRef" TEXT NOT NULL,
    "proofSha256" TEXT NOT NULL,
    "inventoryStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "statedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpYearInventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpOwnerDecision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "decisionNo" INTEGER NOT NULL,
    "setId" TEXT NOT NULL,
    "setHash" TEXT NOT NULL,
    "resultMinor" TEXT NOT NULL,
    "allocationsJson" JSONB NOT NULL,
    "decidedOn" DATE NOT NULL,
    "proofRef" TEXT NOT NULL,
    "proofSha256" TEXT NOT NULL,
    "decisionStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "statedByUserId" TEXT NOT NULL,
    "removedByUserId" TEXT,
    "removedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpOwnerDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCitProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "citProfileJson" TEXT NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCitProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpActivityReport_tenantId_bookId_reportStatus_idx" ON "ErpActivityReport"("tenantId", "bookId", "reportStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ErpActivityReport_tenantId_commandId_key" ON "ErpActivityReport"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpActivityReport_tenantId_bookId_fiscalYear_revision_key" ON "ErpActivityReport"("tenantId", "bookId", "fiscalYear", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "ErpYearInventory_tenantId_commandId_key" ON "ErpYearInventory"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpYearInventory_tenantId_bookId_fiscalYear_revision_key" ON "ErpYearInventory"("tenantId", "bookId", "fiscalYear", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOwnerDecision_tenantId_commandId_key" ON "ErpOwnerDecision"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOwnerDecision_tenantId_bookId_fiscalYear_decisionNo_key" ON "ErpOwnerDecision"("tenantId", "bookId", "fiscalYear", "decisionNo");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCitProfile_tenantId_bookId_revision_key" ON "ErpCitProfile"("tenantId", "bookId", "revision");

-- AddForeignKey
ALTER TABLE "ErpActivityReport" ADD CONSTRAINT "ErpActivityReport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpYearInventory" ADD CONSTRAINT "ErpYearInventory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpOwnerDecision" ADD CONSTRAINT "ErpOwnerDecision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCitProfile" ADD CONSTRAINT "ErpCitProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Every compared column is also asked IS NOT NULL: a CHECK admits NULL.
ALTER TABLE "ErpActivityReport" ADD CONSTRAINT "ErpActivityReport_shape" CHECK (
    "fiscalYear" BETWEEN 2000 AND 2199 AND "revision" >= 1 AND "version" >= 1 AND "blockerCount" >= 0 AND char_length("commandId") BETWEEN 8 AND 200
    AND "reportKind" IN ('WORKSHEET', 'OUTSIDE')
    AND "reportStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'FILED', 'INVALIDATED', 'RETURNED', 'WITHDRAWN', 'SUPERSEDED')
    AND ("reportKind" = 'WORKSHEET') = ("worksheetJson" IS NOT NULL) AND ("worksheetJson" IS NULL) = ("worksheetHash" IS NULL)
    AND ("worksheetJson" IS NULL) = ("setId" IS NULL) AND ("setId" IS NULL) = ("setHash" IS NULL) AND ("setId" IS NULL) = ("formVersion" IS NULL)
    AND ("setId" IS NULL) = ("statedFiguresJson" IS NULL) AND ("setId" IS NULL) = ("reportFindingsJson" IS NULL)
    AND ("worksheetHash" IS NULL OR "worksheetHash" ~ '^[0-9a-f]{64}$') AND ("setHash" IS NULL OR "setHash" ~ '^[0-9a-f]{64}$')
    AND ("reportStatus" NOT IN ('PENDING_APPROVAL', 'APPROVED', 'FILED', 'SUPERSEDED') OR "blockerCount" = 0)
    AND ("submittedAt" IS NULL) = ("submittedByUserId" IS NULL)
    AND ("approvedAt" IS NULL) = ("approvedByUserId" IS NULL)
    AND ("reportStatus" <> 'APPROVED' OR "approvedAt" IS NOT NULL)
    AND "approvedAlone" = COALESCE("approvedByUserId" IN ("preparedByUserId", "submittedByUserId"), false)
);
ALTER TABLE "ErpActivityReport" ADD CONSTRAINT "ErpActivityReport_filed" CHECK (
    ("incomingNumber" IS NULL) = ("filedOn" IS NULL) AND ("filedOn" IS NULL) = ("filedByUserId" IS NULL)
    AND ("filedOn" IS NULL) = ("proofRef" IS NULL) AND ("proofRef" IS NULL) = ("proofSha256" IS NULL)
    AND ("incomingNumber" IS NULL OR char_length("incomingNumber") BETWEEN 1 AND 60) AND ("proofSha256" IS NULL OR "proofSha256" ~ '^[0-9a-f]{64}$')
    AND ("reportStatus" NOT IN ('FILED', 'SUPERSEDED') OR "incomingNumber" IS NOT NULL)
    AND ("reportStatus" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RETURNED', 'INVALIDATED') OR "incomingNumber" IS NULL)
    AND ("correctionRequiredAt" IS NULL OR "incomingNumber" IS NOT NULL)
    AND ("keptCode" IS NULL OR "keptCode" IN ('NO_FIGURE_CHANGED', 'CORRECTION_WINDOW_CLOSED'))
    AND ("keptCode" IS NULL) = ("keptAt" IS NULL) AND ("keptAt" IS NULL) = ("keptByUserId" IS NULL)
    AND ("keptAt" IS NULL OR "correctionRequiredAt" IS NOT NULL)
    AND ("closedAt" IS NULL) = ("closedCode" IS NULL)
    AND ("reportStatus" IN ('INVALIDATED', 'RETURNED', 'WITHDRAWN', 'SUPERSEDED')) = ("closedAt" IS NOT NULL)
);
-- One report is being prepared and one is the filed one.
CREATE UNIQUE INDEX "ErpActivityReport_one_open" ON "ErpActivityReport"("tenantId", "bookId", "fiscalYear") WHERE "reportStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED');
CREATE UNIQUE INDEX "ErpActivityReport_one_filed" ON "ErpActivityReport"("tenantId", "bookId", "fiscalYear") WHERE "reportStatus" = 'FILED';

ALTER TABLE "ErpYearInventory" ADD CONSTRAINT "ErpYearInventory_shape" CHECK (
    "fiscalYear" BETWEEN 2000 AND 2199 AND "revision" >= 1 AND "version" >= 1 AND char_length("commandId") BETWEEN 8 AND 200
    AND "proofSha256" ~ '^[0-9a-f]{64}$' AND "inventoryStatus" IN ('PROPOSED', 'APPROVED', 'DECLINED', 'REPLACED')
    AND (("inventoryKind" = 'COUNTED' AND "countedOn" IS NOT NULL AND "countAreasJson" IS NOT NULL AND "netSalesMinor" IS NULL)
      OR ("inventoryKind" = 'EXEMPT_SMALL' AND "countedOn" IS NULL AND "countAreasJson" IS NULL AND "netSalesMinor" IS NOT NULL AND "netSalesMinor" ~ '^-?[0-9]{1,15}$'))
    AND ("decidedByUserId" IS NULL) = ("decidedAt" IS NULL) AND ("inventoryStatus" = 'PROPOSED') = ("decidedAt" IS NULL)
    AND (NOT "approvedAlone" OR ("inventoryStatus" IN ('APPROVED', 'REPLACED') AND "decidedByUserId" = "statedByUserId"))
);
CREATE UNIQUE INDEX "ErpYearInventory_one_proposed" ON "ErpYearInventory"("tenantId", "bookId", "fiscalYear") WHERE "inventoryStatus" = 'PROPOSED';
CREATE UNIQUE INDEX "ErpYearInventory_one_approved" ON "ErpYearInventory"("tenantId", "bookId", "fiscalYear") WHERE "inventoryStatus" = 'APPROVED';

ALTER TABLE "ErpOwnerDecision" ADD CONSTRAINT "ErpOwnerDecision_shape" CHECK (
    "fiscalYear" BETWEEN 2000 AND 2199 AND "decisionNo" >= 1 AND "version" >= 1 AND char_length("commandId") BETWEEN 8 AND 200
    AND "setHash" ~ '^[0-9a-f]{64}$' AND "proofSha256" ~ '^[0-9a-f]{64}$' AND "resultMinor" ~ '^-?[0-9]{1,15}$'
    AND "decisionStatus" IN ('ACTIVE', 'REMOVED')
    AND ("decisionStatus" = 'REMOVED') = ("removedAt" IS NOT NULL) AND ("removedAt" IS NULL) = ("removedByUserId" IS NULL)
);
CREATE UNIQUE INDEX "ErpOwnerDecision_one_active" ON "ErpOwnerDecision"("tenantId", "bookId", "fiscalYear") WHERE "decisionStatus" = 'ACTIVE';
ALTER TABLE "ErpCitProfile" ADD CONSTRAINT "ErpCitProfile_shape" CHECK ("revision" >= 1);

-- ─── What never changes ────────────────────────────────────────────────────
-- What a report says is written once. It moves forward only, it is made from
-- and approved against the year's approved final statements, and a number once
-- recorded stays: a wrong one is withdrawn with its row, never rewritten.
CREATE OR REPLACE FUNCTION erp_activity_report_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['reportStatus', 'submittedByUserId', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'incomingNumber', 'filedOn', 'filedByUserId',
                           'proofRef', 'proofSha256', 'correctsReportId', 'correctionRequiredAt', 'keptCode', 'keptByUserId', 'keptAt', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: the book is not this workspace''s';
        END IF;
        IF NEW."version" <> 1 OR NEW."reportStatus" IS DISTINCT FROM (CASE NEW."reportKind" WHEN 'WORKSHEET' THEN 'DRAFT' ELSE 'FILED' END) THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: a worksheet starts as a draft, a number alone as filed';
        END IF;
    ELSE
        IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving OR NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: what a report says is written once';
        END IF;
        IF NOT ((OLD."reportStatus" = 'DRAFT' AND NEW."reportStatus" IN ('PENDING_APPROVAL', 'WITHDRAWN', 'INVALIDATED'))
             OR (OLD."reportStatus" = 'PENDING_APPROVAL' AND NEW."reportStatus" IN ('APPROVED', 'RETURNED', 'WITHDRAWN', 'INVALIDATED'))
             OR (OLD."reportStatus" = 'APPROVED' AND NEW."reportStatus" IN ('FILED', 'WITHDRAWN', 'INVALIDATED'))
             OR (OLD."reportStatus" = 'FILED' AND NEW."reportStatus" IN ('FILED', 'SUPERSEDED', 'WITHDRAWN'))) THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: a report moves only forward';
        END IF;
        IF OLD."incomingNumber" IS NOT NULL AND (NEW."incomingNumber" IS DISTINCT FROM OLD."incomingNumber" OR NEW."filedOn" IS DISTINCT FROM OLD."filedOn"
             OR NEW."filedByUserId" IS DISTINCT FROM OLD."filedByUserId" OR NEW."proofRef" IS DISTINCT FROM OLD."proofRef" OR NEW."proofSha256" IS DISTINCT FROM OLD."proofSha256"
             OR NEW."correctsReportId" IS DISTINCT FROM OLD."correctsReportId") THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: a recorded number never changes';
        END IF;
        IF OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt" OR NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId") THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: an approval never changes';
        END IF;
        IF NEW."reportStatus" = 'APPROVED' AND NEW."approvedAlone" AND NOT EXISTS (
            SELECT 1 FROM (SELECT s."secondApprover" FROM "ErpCloseApproverSetting" s WHERE s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId" ORDER BY s."revision" DESC LIMIT 1) last
             WHERE NOT last."secondApprover") THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_SELF_APPROVAL: this book needs a second person';
        END IF;
    END IF;
    IF NEW."reportStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED') OR (NEW."reportStatus" = 'FILED' AND TG_OP = 'UPDATE' AND OLD."reportStatus" = 'APPROVED') THEN
        IF NOT EXISTS (
            SELECT 1 FROM "ErpStatementSet" s WHERE s."id" = NEW."setId" AND s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId" AND s."fiscalYear" = NEW."fiscalYear"
               AND s."contentHash" = NEW."setHash" AND s."statementBasis" = 'FINAL' AND s."setStatus" = 'APPROVED' AND s."correctionRequiredAt" IS NULL) THEN
            RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_STATEMENTS: a worksheet rests on the year''s approved final statements';
        END IF;
    END IF;
    IF NEW."correctsReportId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpActivityReport" r WHERE r."id" = NEW."correctsReportId" AND r."id" <> NEW."id" AND r."tenantId" = NEW."tenantId" AND r."bookId" = NEW."bookId"
           AND r."fiscalYear" = NEW."fiscalYear" AND r."incomingNumber" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_ACTIVITY_REPORT_FIXED: a correction names a filed report of its own year';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_activity_report_guard BEFORE INSERT OR UPDATE ON "ErpActivityReport" FOR EACH ROW EXECUTE FUNCTION erp_activity_report_guard();

CREATE OR REPLACE FUNCTION erp_year_inventory_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['inventoryStatus', 'decidedByUserId', 'decidedAt', 'approvedAlone', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."inventoryStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_YEAR_INVENTORY_FIXED: a record of a count starts as a proposal of its own book';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving OR NEW."version" <> OLD."version" + 1
       OR NOT ((OLD."inventoryStatus" = 'PROPOSED' AND NEW."inventoryStatus" IN ('APPROVED', 'DECLINED')) OR (OLD."inventoryStatus" = 'APPROVED' AND NEW."inventoryStatus" = 'REPLACED'))
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId" OR NEW."approvedAlone" <> OLD."approvedAlone")) THEN
        RAISE EXCEPTION 'ERP_YEAR_INVENTORY_FIXED: a record of a count is decided once, and another replaces it';
    END IF;
    IF NEW."inventoryStatus" = 'APPROVED' AND (NEW."decidedByUserId" = NEW."statedByUserId") <> NEW."approvedAlone" THEN
        RAISE EXCEPTION 'ERP_YEAR_INVENTORY_FIXED: an approval by the same person is marked';
    END IF;
    IF NEW."approvedAlone" AND NOT OLD."approvedAlone" AND NOT EXISTS (
        SELECT 1 FROM (SELECT s."secondApprover" FROM "ErpCloseApproverSetting" s WHERE s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId" ORDER BY s."revision" DESC LIMIT 1) last
         WHERE NOT last."secondApprover") THEN
        RAISE EXCEPTION 'ERP_YEAR_INVENTORY_SELF_APPROVAL: this book needs a second person';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_year_inventory_guard BEFORE INSERT OR UPDATE ON "ErpYearInventory" FOR EACH ROW EXECUTE FUNCTION erp_year_inventory_guard();

CREATE OR REPLACE FUNCTION erp_owner_decision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."decisionStatus" <> 'ACTIVE' OR NEW."version" <> 1 OR NOT EXISTS (
            SELECT 1 FROM "ErpStatementSet" s WHERE s."id" = NEW."setId" AND s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId" AND s."fiscalYear" = NEW."fiscalYear"
               AND s."contentHash" = NEW."setHash" AND s."statementBasis" = 'FINAL' AND s."setStatus" = 'APPROVED') THEN
            RAISE EXCEPTION 'ERP_OWNER_DECISION_FIXED: a decision adopts the year''s approved final statements';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - ARRAY['decisionStatus', 'removedByUserId', 'removedAt', 'version'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['decisionStatus', 'removedByUserId', 'removedAt', 'version']
       OR OLD."decisionStatus" <> 'ACTIVE' OR NEW."decisionStatus" <> 'REMOVED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_OWNER_DECISION_FIXED: a recorded decision is only removed, and another recorded';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_owner_decision_guard BEFORE INSERT OR UPDATE ON "ErpOwnerDecision" FOR EACH ROW EXECUTE FUNCTION erp_owner_decision_guard();

CREATE TRIGGER erp_filing_rewrap_only BEFORE UPDATE ON "ErpCitProfile" FOR EACH ROW EXECUTE FUNCTION erp_filing_rewrap_only('citProfileJson');

-- The application deletes none of these. A tenant purge retains them with the book.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpActivityReport", "ErpYearInventory", "ErpOwnerDecision", "ErpCitProfile" TO app_user;
        REVOKE DELETE ON "ErpActivityReport", "ErpYearInventory", "ErpOwnerDecision", "ErpCitProfile" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpActivityReport', 'ErpYearInventory', 'ErpOwnerDecision', 'ErpCitProfile']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
