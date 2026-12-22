-- Inflect Business P18.1: the fixed-asset register, its schedules and the
-- monthly depreciation batches.
--
-- Additive: new tables only. FORWARD-ONLY: a rollback of the application
-- leaves them unread. Statuses are text held by CHECKs.

CREATE TABLE "ErpAssetClass" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "costAccount" TEXT NOT NULL,
    "accumulatedAccount" TEXT NOT NULL,
    "expenseAccount" TEXT NOT NULL,
    "impairmentAccount" TEXT NOT NULL,
    "gainAccount" TEXT NOT NULL,
    "lossAccount" TEXT NOT NULL,
    "usefulLifeMonths" INTEGER NOT NULL,
    "taxCategory" TEXT NOT NULL,
    "classStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpAssetClass_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "assetNumber" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceBillId" TEXT,
    "sourceJournalId" TEXT,
    "sourceAccount" TEXT,
    "sourceReference" TEXT NOT NULL,
    "itAssetId" TEXT,
    "acquiredOn" DATE NOT NULL,
    "inServiceOn" DATE NOT NULL,
    "costMinor" INTEGER NOT NULL,
    "accountsJson" JSONB NOT NULL,
    "assetStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "contentHash" TEXT NOT NULL,
    "capitalizationJournalId" TEXT,
    "preparedByUserId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "disposedOn" DATE,
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FixedAssetComponent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "componentNo" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "costMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetComponent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FixedAssetSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "schedulePurpose" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "depreciationMethod" TEXT NOT NULL,
    "depreciableMinor" INTEGER NOT NULL,
    "residualMinor" INTEGER NOT NULL,
    "lifeMonths" INTEGER,
    "annualRateBp" INTEGER,
    "taxCategory" TEXT,
    "rulesetVersion" TEXT,
    "priorDepreciatedMinor" INTEGER NOT NULL DEFAULT 0,
    "firstPeriod" TEXT NOT NULL,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetSchedule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FixedAssetAllocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "fromPeriod" TEXT NOT NULL,
    "sharesJson" JSONB NOT NULL,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetAllocation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FixedAssetEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "eventNo" INTEGER NOT NULL,
    "eventKind" TEXT NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "contentJson" JSONB NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceFileId" TEXT,
    "eventStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "journalId" TEXT,
    "proposedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpDepreciationRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "runNo" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "runStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "contentHash" TEXT NOT NULL,
    "bookTotalMinor" INTEGER NOT NULL,
    "taxTotalMinor" INTEGER NOT NULL,
    "journalId" TEXT,
    "preparedByUserId" TEXT NOT NULL,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDepreciationRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpDepreciationLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "schedulePurpose" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "cumulativeMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDepreciationLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErpAssetClass_tenantId_bookId_code_key" ON "ErpAssetClass"("tenantId", "bookId", "code");

CREATE INDEX "FixedAsset_tenantId_bookId_assetStatus_createdAt_idx" ON "FixedAsset"("tenantId", "bookId", "assetStatus", "createdAt");

CREATE INDEX "FixedAsset_classId_idx" ON "FixedAsset"("classId");

CREATE INDEX "FixedAsset_tenantId_sourceBillId_idx" ON "FixedAsset"("tenantId", "sourceBillId");

CREATE UNIQUE INDEX "FixedAsset_tenantId_commandId_key" ON "FixedAsset"("tenantId", "commandId");

CREATE UNIQUE INDEX "FixedAsset_tenantId_bookId_assetNumber_key" ON "FixedAsset"("tenantId", "bookId", "assetNumber");

CREATE INDEX "FixedAssetComponent_tenantId_idx" ON "FixedAssetComponent"("tenantId");

CREATE UNIQUE INDEX "FixedAssetComponent_assetId_componentNo_key" ON "FixedAssetComponent"("assetId", "componentNo");

CREATE INDEX "FixedAssetSchedule_assetId_idx" ON "FixedAssetSchedule"("assetId");

CREATE INDEX "FixedAssetSchedule_tenantId_idx" ON "FixedAssetSchedule"("tenantId");

CREATE UNIQUE INDEX "FixedAssetSchedule_componentId_schedulePurpose_revision_key" ON "FixedAssetSchedule"("componentId", "schedulePurpose", "revision");

CREATE INDEX "FixedAssetAllocation_tenantId_idx" ON "FixedAssetAllocation"("tenantId");

CREATE UNIQUE INDEX "FixedAssetAllocation_assetId_revision_key" ON "FixedAssetAllocation"("assetId", "revision");

CREATE INDEX "FixedAssetEvent_tenantId_bookId_eventStatus_idx" ON "FixedAssetEvent"("tenantId", "bookId", "eventStatus");

CREATE UNIQUE INDEX "FixedAssetEvent_tenantId_commandId_key" ON "FixedAssetEvent"("tenantId", "commandId");

CREATE UNIQUE INDEX "FixedAssetEvent_assetId_eventNo_key" ON "FixedAssetEvent"("assetId", "eventNo");

CREATE UNIQUE INDEX "ErpDepreciationRun_tenantId_commandId_key" ON "ErpDepreciationRun"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpDepreciationRun_tenantId_bookId_periodCode_runNo_key" ON "ErpDepreciationRun"("tenantId", "bookId", "periodCode", "runNo");

CREATE INDEX "ErpDepreciationLine_assetId_idx" ON "ErpDepreciationLine"("assetId");

CREATE INDEX "ErpDepreciationLine_componentId_schedulePurpose_idx" ON "ErpDepreciationLine"("componentId", "schedulePurpose");

CREATE INDEX "ErpDepreciationLine_tenantId_idx" ON "ErpDepreciationLine"("tenantId");

CREATE UNIQUE INDEX "ErpDepreciationLine_runId_componentId_schedulePurpose_key" ON "ErpDepreciationLine"("runId", "componentId", "schedulePurpose");

ALTER TABLE "ErpAssetClass" ADD CONSTRAINT "ErpAssetClass_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ErpAssetClass"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "FixedAssetComponent" ADD CONSTRAINT "FixedAssetComponent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetComponent" ADD CONSTRAINT "FixedAssetComponent_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "FixedAssetComponent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetAllocation" ADD CONSTRAINT "FixedAssetAllocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetAllocation" ADD CONSTRAINT "FixedAssetAllocation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ErpDepreciationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "FixedAssetComponent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpAssetClass" ADD CONSTRAINT "ErpAssetClass_shape" CHECK ("classStatus" IN ('ACTIVE','RETIRED') AND "taxCategory" IN ('I','II','III','IV','V','VI','VII') AND "usefulLifeMonths" BETWEEN 1 AND 1200 AND "version" >= 1);
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_status" CHECK ("assetStatus" IN ('DRAFT','PENDING_APPROVAL','ACTIVE','DISPOSED','REJECTED','WITHDRAWN'));
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_source" CHECK (("sourceKind" = 'SUPPLIER_BILL' AND "sourceBillId" IS NOT NULL AND "sourceAccount" IS NOT NULL) OR ("sourceKind" = 'JOURNAL' AND "sourceJournalId" IS NOT NULL AND "sourceAccount" IS NOT NULL) OR ("sourceKind" = 'OPENING' AND "sourceBillId" IS NULL));
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_amounts" CHECK ("costMinor" > 0 AND "assetNumber" >= 1 AND "inServiceOn" >= "acquiredOn" AND "version" >= 1);
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_approved" CHECK (("assetStatus" IN ('ACTIVE','DISPOSED')) = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_two_people" CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "preparedByUserId");
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposed" CHECK (("assetStatus" = 'DISPOSED') = ("disposedOn" IS NOT NULL));
ALTER TABLE "FixedAssetComponent" ADD CONSTRAINT "FixedAssetComponent_shape" CHECK ("costMinor" > 0 AND "componentNo" >= 1);
ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_shape" CHECK ("schedulePurpose" IN ('BOOK','TAX') AND "depreciationMethod" = 'STRAIGHT_LINE' AND "revision" >= 1 AND "depreciableMinor" >= 0 AND "residualMinor" >= 0 AND "priorDepreciatedMinor" >= 0 AND "firstPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_measure" CHECK (("schedulePurpose" = 'BOOK' AND "lifeMonths" IS NOT NULL AND "lifeMonths" >= 1 AND "annualRateBp" IS NULL) OR ("schedulePurpose" = 'TAX' AND "annualRateBp" IS NOT NULL AND "annualRateBp" BETWEEN 1 AND 10000 AND "taxCategory" IS NOT NULL AND "rulesetVersion" IS NOT NULL));
ALTER TABLE "FixedAssetAllocation" ADD CONSTRAINT "FixedAssetAllocation_shape" CHECK ("revision" >= 1 AND "fromPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_shape" CHECK ("eventKind" IN ('TRANSFER','IMPAIRMENT','ESTIMATE','DISPOSAL') AND "eventStatus" IN ('PROPOSED','APPROVED','REJECTED','WITHDRAWN') AND "eventNo" >= 1);
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_decided" CHECK (("eventStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_two_people" CHECK ("eventStatus" <> 'APPROVED' OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "proposedByUserId"));
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_shape" CHECK ("runStatus" IN ('PREPARED','POSTED','DISCARDED') AND "runNo" >= 1 AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_approved" CHECK (("runStatus" = 'POSTED') = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_two_people" CHECK ("approvedByUserId" IS NULL OR "approvedByUserId" <> "preparedByUserId");
ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_shape" CHECK ("schedulePurpose" IN ('BOOK','TAX') AND "amountMinor" <> 0 AND "cumulativeMinor" >= 0);

-- ─── Guards ────────────────────────────────────────────────────────────────
-- @@GUARDS@@
CREATE UNIQUE INDEX "ErpDepreciationRun_one_prepared" ON "ErpDepreciationRun"("tenantId", "bookId", "periodCode") WHERE "runStatus" = 'PREPARED';

-- ─── Grants: nothing here is ever deleted by the application ───────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpAssetClass", "FixedAsset", "FixedAssetComponent", "FixedAssetSchedule", "FixedAssetAllocation", "FixedAssetEvent", "ErpDepreciationRun", "ErpDepreciationLine" TO app_user;
        REVOKE DELETE ON "ErpAssetClass", "FixedAsset", "FixedAssetComponent", "FixedAssetSchedule", "FixedAssetAllocation", "FixedAssetEvent", "ErpDepreciationRun", "ErpDepreciationLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpAssetClass', 'FixedAsset', 'FixedAssetComponent', 'FixedAssetSchedule', 'FixedAssetAllocation', 'FixedAssetEvent', 'ErpDepreciationRun', 'ErpDepreciationLine']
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
