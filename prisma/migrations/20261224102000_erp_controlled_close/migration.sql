-- Inflect Business P18.2: close runs, their checklist, reviewed outside
-- balances, closing adjustments and logged reopenings.
--
-- Additive: new tables only. FORWARD-ONLY: a rollback of the application
-- leaves them unread. Statuses are text held by CHECKs.

CREATE TABLE "ErpCloseRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "yearEnd" BOOLEAN NOT NULL,
    "closeStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "snapshotNo" INTEGER,
    "frozenHash" TEXT,
    "frozenAt" TIMESTAMP(3),
    "frozenByUserId" TEXT,
    "startedByUserId" TEXT NOT NULL,
    "lockedByUserId" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lockedPeriodVersion" INTEGER,
    "supersedesRunId" TEXT,
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCloseSnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "closeRunId" TEXT NOT NULL,
    "snapshotNo" INTEGER NOT NULL,
    "frozenJson" JSONB NOT NULL,
    "frozenHash" TEXT NOT NULL,
    "differencesJson" JSONB NOT NULL,
    "frozenByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCloseItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "closeRunId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "itemKind" TEXT NOT NULL,
    "itemStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "signedWatermark" TEXT,
    "signedReadingJson" JSONB,
    "signedByUserId" TEXT,
    "signedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCloseImport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "balancesJson" JSONB NOT NULL,
    "pendingJson" JSONB NOT NULL,
    "pendingCount" INTEGER NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceSha256" TEXT,
    "contentHash" TEXT NOT NULL,
    "importStatus" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    "preparedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseImport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCloseAdjustment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "closeRunId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "adjustmentNo" INTEGER NOT NULL,
    "adjustmentKind" TEXT NOT NULL,
    "contentJson" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "reversesOn" DATE,
    "evidenceReference" TEXT NOT NULL,
    "adjustmentStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "journalId" TEXT,
    "reversalJournalId" TEXT,
    "proposedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPeriodReopening" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "periodVersion" INTEGER NOT NULL,
    "closeRunId" TEXT,
    "requestCode" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "reopeningStatus" TEXT NOT NULL DEFAULT 'REQUESTED',
    "effectsJson" JSONB,
    "requestedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPeriodReopening_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpCloseRun_tenantId_periodId_idx" ON "ErpCloseRun"("tenantId", "periodId");

CREATE UNIQUE INDEX "ErpCloseRun_tenantId_commandId_key" ON "ErpCloseRun"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpCloseRun_tenantId_bookId_periodCode_revision_key" ON "ErpCloseRun"("tenantId", "bookId", "periodCode", "revision");

CREATE INDEX "ErpCloseSnapshot_tenantId_idx" ON "ErpCloseSnapshot"("tenantId");

CREATE UNIQUE INDEX "ErpCloseSnapshot_closeRunId_snapshotNo_key" ON "ErpCloseSnapshot"("closeRunId", "snapshotNo");

CREATE INDEX "ErpCloseItem_tenantId_idx" ON "ErpCloseItem"("tenantId");

CREATE UNIQUE INDEX "ErpCloseItem_closeRunId_itemCode_key" ON "ErpCloseItem"("closeRunId", "itemCode");

CREATE UNIQUE INDEX "ErpCloseImport_tenantId_commandId_key" ON "ErpCloseImport"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpCloseImport_tenantId_bookId_periodCode_sourceCode_revisi_key" ON "ErpCloseImport"("tenantId", "bookId", "periodCode", "sourceCode", "revision");

CREATE INDEX "ErpCloseAdjustment_tenantId_bookId_periodCode_idx" ON "ErpCloseAdjustment"("tenantId", "bookId", "periodCode");

CREATE UNIQUE INDEX "ErpCloseAdjustment_tenantId_commandId_key" ON "ErpCloseAdjustment"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpCloseAdjustment_closeRunId_adjustmentNo_key" ON "ErpCloseAdjustment"("closeRunId", "adjustmentNo");

CREATE INDEX "ErpPeriodReopening_tenantId_bookId_periodCode_createdAt_idx" ON "ErpPeriodReopening"("tenantId", "bookId", "periodCode", "createdAt");

CREATE INDEX "ErpPeriodReopening_tenantId_periodId_idx" ON "ErpPeriodReopening"("tenantId", "periodId");

CREATE UNIQUE INDEX "ErpPeriodReopening_tenantId_commandId_key" ON "ErpPeriodReopening"("tenantId", "commandId");

ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseSnapshot" ADD CONSTRAINT "ErpCloseSnapshot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseSnapshot" ADD CONSTRAINT "ErpCloseSnapshot_closeRunId_fkey" FOREIGN KEY ("closeRunId") REFERENCES "ErpCloseRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseItem" ADD CONSTRAINT "ErpCloseItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseItem" ADD CONSTRAINT "ErpCloseItem_closeRunId_fkey" FOREIGN KEY ("closeRunId") REFERENCES "ErpCloseRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_closeRunId_fkey" FOREIGN KEY ("closeRunId") REFERENCES "ErpCloseRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_status" CHECK ("closeStatus" IN ('OPEN','PROVISIONAL','LOCKED','REOPENED','ABANDONED') AND "revision" >= 1 AND "version" >= 1 AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_frozen" CHECK ("closeStatus" NOT IN ('PROVISIONAL','LOCKED','REOPENED') OR ("snapshotNo" IS NOT NULL AND "frozenHash" IS NOT NULL AND "frozenAt" IS NOT NULL AND "frozenByUserId" IS NOT NULL));
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_locked" CHECK (("closeStatus" IN ('LOCKED','REOPENED')) = ("lockedByUserId" IS NOT NULL AND "lockedAt" IS NOT NULL AND "lockedPeriodVersion" IS NOT NULL));
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_two_people" CHECK ("lockedByUserId" IS NULL OR "lockedByUserId" <> "frozenByUserId");
ALTER TABLE "ErpCloseItem" ADD CONSTRAINT "ErpCloseItem_shape" CHECK ("itemKind" IN ('SOURCE','STEP') AND "itemStatus" IN ('OPEN','SIGNED','STALE','NOT_APPLICABLE') AND ("itemStatus" <> 'SIGNED' OR ("signedWatermark" IS NOT NULL AND "signedByUserId" IS NOT NULL AND "signedAt" IS NOT NULL)));
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_shape" CHECK ("sourceCode" IN ('BANK','PAYROLL','INVENTORY') AND "importStatus" IN ('PENDING_REVIEW','APPROVED','REJECTED','SUPERSEDED') AND "pendingCount" >= 0 AND "revision" >= 1);
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_decided" CHECK (("importStatus" = 'PENDING_REVIEW') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_two_people" CHECK ("importStatus" NOT IN ('APPROVED','SUPERSEDED') OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId"));
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_shape" CHECK ("adjustmentKind" IN ('ACCRUAL','PREPAYMENT','FX_REMEASUREMENT','CLOSING_TRANSFER','CORPORATE_TAX','OTHER') AND "adjustmentStatus" IN ('PROPOSED','POSTED','REJECTED','WITHDRAWN') AND "adjustmentNo" >= 1);
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_decided" CHECK (("adjustmentStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_posted" CHECK ("adjustmentStatus" <> 'POSTED' OR ("journalId" IS NOT NULL AND "decidedByUserId" <> "proposedByUserId"));
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_shape" CHECK ("reopeningStatus" IN ('REQUESTED','APPROVED','REJECTED','WITHDRAWN') AND "periodVersion" >= 1);
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_decided" CHECK (("reopeningStatus" = 'REQUESTED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_two_people" CHECK ("reopeningStatus" <> 'APPROVED' OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "requestedByUserId" AND "effectsJson" IS NOT NULL));

-- ─── Guards ────────────────────────────────────────────────────────────────
-- @@GUARDS@@
CREATE UNIQUE INDEX "ErpCloseRun_one_live" ON "ErpCloseRun"("tenantId", "periodId") WHERE "closeStatus" IN ('OPEN', 'PROVISIONAL', 'LOCKED');
CREATE UNIQUE INDEX "ErpCloseImport_one_approved" ON "ErpCloseImport"("tenantId", "bookId", "periodCode", "sourceCode") WHERE "importStatus" = 'APPROVED';
CREATE UNIQUE INDEX "ErpPeriodReopening_one_requested" ON "ErpPeriodReopening"("tenantId", "periodId") WHERE "reopeningStatus" = 'REQUESTED';

-- ─── Grants: nothing here is ever deleted by the application ───────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpCloseRun", "ErpCloseSnapshot", "ErpCloseItem", "ErpCloseImport", "ErpCloseAdjustment", "ErpPeriodReopening" TO app_user;
        REVOKE DELETE ON "ErpCloseRun", "ErpCloseSnapshot", "ErpCloseItem", "ErpCloseImport", "ErpCloseAdjustment", "ErpPeriodReopening" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpCloseRun', 'ErpCloseSnapshot', 'ErpCloseItem', 'ErpCloseImport', 'ErpCloseAdjustment', 'ErpPeriodReopening']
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
