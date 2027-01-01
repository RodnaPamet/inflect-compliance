-- Inflect Business P27: bringing records over, one parallel month, the
-- cutover to ERP and what follows a database restore.
--
-- Additive: sixteen new tables, and one new trigger on "ErpIssuerRoute" (a
-- route that makes ERP the issuer needs a finished cutover of the book's
-- sales, or a rehearsal workspace). No stored row changes: no company issues
-- from ERP yet.
--
-- FORWARD-ONLY. A rollback of the application leaves the tables unused; the
-- trigger then still refuses a native route, which is the safe side.

CREATE TABLE "ErpRehearsalWorkspace" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "markedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpRehearsalWorkspace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpMigrationPack" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "packNo" INTEGER NOT NULL,
    "contract" TEXT NOT NULL,
    "sourceLabel" TEXT NOT NULL,
    "sourceExportedAt" TIMESTAMP(3) NOT NULL,
    "cutoverDay" DATE NOT NULL,
    "sourceCurrency" TEXT NOT NULL,
    "packStatus" TEXT NOT NULL DEFAULT 'STAGING',
    "manifestJson" JSONB,
    "manifestHash" TEXT,
    "signedByUserId" TEXT,
    "signedAt" TIMESTAMP(3),
    "readingJson" JSONB,
    "readingHash" TEXT,
    "acceptedByUserId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "withdrawnByUserId" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnCode" TEXT,
    "createKey" TEXT NOT NULL,
    "createFingerprint" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpMigrationPack_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpMigrationPart" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "rowKind" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "controlJson" JSONB NOT NULL,
    "partHash" TEXT,
    "partStatus" TEXT NOT NULL DEFAULT 'STAGED',
    "loadedThrough" INTEGER NOT NULL DEFAULT 0,
    "loadedByUserId" TEXT,
    "loadedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "targetId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpMigrationPart_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpMigrationRow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "rowKind" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "sourceId" TEXT NOT NULL,
    "migrationContent" TEXT NOT NULL,
    "rowHash" TEXT NOT NULL,
    "rowStatus" TEXT NOT NULL DEFAULT 'WAITING',
    "outcomeCode" TEXT,
    "targetType" TEXT,
    "targetId" TEXT,
    "setAsideCode" TEXT,
    "setAsideByUserId" TEXT,
    "setAsideAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpMigrationRow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayrollHistoryMonth" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "historyFigures" TEXT NOT NULL,
    "figuresHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayrollHistoryMonth_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpParallelRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "runStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "formerSystemLabel" TEXT NOT NULL,
    "openedByUserId" TEXT NOT NULL,
    "signedOffByUserId" TEXT,
    "signedOffAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "certificateJson" JSONB,
    "certificateHash" TEXT,
    "certificateSeal" TEXT,
    "abandonedAt" TIMESTAMP(3),
    "createKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpParallelRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpParallelCheck" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "checkKind" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "formerFiguresJson" JSONB NOT NULL,
    "erpFiguresJson" JSONB NOT NULL,
    "checkResult" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpParallelCheck_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpParallelVariance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "lineCode" TEXT NOT NULL,
    "formerAmount" TEXT,
    "erpAmount" TEXT,
    "differenceAmount" TEXT,
    "varianceStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "causeCode" TEXT,
    "evidenceReference" TEXT,
    "explainedByUserId" TEXT,
    "explainedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpParallelVariance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpParallelCertificate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "certificateJson" JSONB NOT NULL,
    "certificateHash" TEXT NOT NULL,
    "certificateSeal" TEXT NOT NULL,
    "takenByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpParallelCertificate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCutoverDrill" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "drillKind" TEXT NOT NULL,
    "drillOutcome" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "measuresJson" JSONB NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "attemptId" TEXT,
    "recordedByUserId" TEXT NOT NULL,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewOutcome" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "createKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCutoverDrill_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCutover" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "cutoverNo" INTEGER NOT NULL,
    "cutoverDay" DATE NOT NULL,
    "cutoverStatus" TEXT NOT NULL DEFAULT 'PLANNED',
    "formerSystemLabel" TEXT,
    "withCrm" BOOLEAN NOT NULL DEFAULT false,
    "certificateId" TEXT,
    "freezeJson" JSONB,
    "freezeHash" TEXT,
    "frozenByUserId" TEXT,
    "frozenAt" TIMESTAMP(3),
    "endedByUserId" TEXT,
    "endedAt" TIMESTAMP(3),
    "endedCode" TEXT,
    "createKey" TEXT NOT NULL,
    "createFingerprint" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCutover_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCutoverDomain" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cutoverId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "domainState" TEXT NOT NULL DEFAULT 'PLANNED',
    "nativeFrom" DATE,
    "nativeByUserId" TEXT,
    "nativeAt" TIMESTAMP(3),
    "returnedByUserId" TEXT,
    "returnedAt" TIMESTAMP(3),
    "returnedCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCutoverDomain_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCutoverItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cutoverId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "itemSubject" TEXT NOT NULL DEFAULT '',
    "itemStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "systemChecked" BOOLEAN NOT NULL DEFAULT false,
    "evidenceReference" TEXT,
    "validUntil" DATE,
    "ownerUserId" TEXT,
    "backupUserId" TEXT,
    "formerLastNumber" DOUBLE PRECISION,
    "taskId" TEXT,
    "answeredByUserId" TEXT,
    "answeredAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCutoverItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCutoverSignature" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cutoverId" TEXT NOT NULL,
    "capacity" TEXT NOT NULL,
    "signedHash" TEXT NOT NULL,
    "signedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCutoverSignature_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpNumberFloor" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "floorNumber" DOUBLE PRECISION NOT NULL,
    "floorCause" TEXT NOT NULL,
    "causeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpNumberFloor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpLostEffect" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "holdId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "effectKind" TEXT NOT NULL,
    "effectReference" TEXT NOT NULL,
    "sourceReference" TEXT,
    "documentNumber" DOUBLE PRECISION,
    "happenedOn" DATE NOT NULL,
    "effectState" TEXT NOT NULL DEFAULT 'OPEN',
    "settledCode" TEXT,
    "settledTargetId" TEXT,
    "evidenceReference" TEXT,
    "settledByUserId" TEXT,
    "settledAt" TIMESTAMP(3),
    "recordedTargetId" TEXT,
    "recordedByUserId" TEXT,
    "recordedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpLostEffect_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErpRehearsalWorkspace_tenantId_key" ON "ErpRehearsalWorkspace"("tenantId");

CREATE INDEX "ErpMigrationPack_tenantId_bookId_packStatus_idx" ON "ErpMigrationPack"("tenantId", "bookId", "packStatus");

CREATE UNIQUE INDEX "ErpMigrationPack_tenantId_id_key" ON "ErpMigrationPack"("tenantId", "id");

CREATE UNIQUE INDEX "ErpMigrationPack_tenantId_bookId_packNo_key" ON "ErpMigrationPack"("tenantId", "bookId", "packNo");

CREATE UNIQUE INDEX "ErpMigrationPack_tenantId_createKey_key" ON "ErpMigrationPack"("tenantId", "createKey");

CREATE INDEX "ErpMigrationPart_tenantId_bookId_rowKind_idx" ON "ErpMigrationPart"("tenantId", "bookId", "rowKind");

CREATE UNIQUE INDEX "ErpMigrationPart_tenantId_id_key" ON "ErpMigrationPart"("tenantId", "id");

CREATE UNIQUE INDEX "ErpMigrationPart_tenantId_packId_rowKind_key" ON "ErpMigrationPart"("tenantId", "packId", "rowKind");

CREATE INDEX "ErpMigrationRow_tenantId_partId_rowStatus_lineNo_idx" ON "ErpMigrationRow"("tenantId", "partId", "rowStatus", "lineNo");

CREATE INDEX "ErpMigrationRow_tenantId_targetType_targetId_idx" ON "ErpMigrationRow"("tenantId", "targetType", "targetId");

CREATE UNIQUE INDEX "ErpMigrationRow_tenantId_partId_lineNo_key" ON "ErpMigrationRow"("tenantId", "partId", "lineNo");

CREATE UNIQUE INDEX "ErpMigrationRow_tenantId_partId_sourceId_key" ON "ErpMigrationRow"("tenantId", "partId", "sourceId");

CREATE INDEX "ErpPayrollHistoryMonth_tenantId_employmentId_periodCode_idx" ON "ErpPayrollHistoryMonth"("tenantId", "employmentId", "periodCode");

CREATE INDEX "ErpPayrollHistoryMonth_tenantId_bookId_periodCode_idx" ON "ErpPayrollHistoryMonth"("tenantId", "bookId", "periodCode");

CREATE UNIQUE INDEX "ErpPayrollHistoryMonth_tenantId_rowId_key" ON "ErpPayrollHistoryMonth"("tenantId", "rowId");

CREATE UNIQUE INDEX "ErpPayrollHistoryMonth_tenantId_packId_employmentId_periodC_key" ON "ErpPayrollHistoryMonth"("tenantId", "packId", "employmentId", "periodCode");

CREATE INDEX "ErpParallelRun_tenantId_bookId_periodCode_idx" ON "ErpParallelRun"("tenantId", "bookId", "periodCode");

CREATE INDEX "ErpParallelRun_tenantId_periodId_idx" ON "ErpParallelRun"("tenantId", "periodId");

CREATE UNIQUE INDEX "ErpParallelRun_tenantId_id_key" ON "ErpParallelRun"("tenantId", "id");

CREATE UNIQUE INDEX "ErpParallelRun_tenantId_createKey_key" ON "ErpParallelRun"("tenantId", "createKey");

CREATE UNIQUE INDEX "ErpParallelCheck_tenantId_id_key" ON "ErpParallelCheck"("tenantId", "id");

CREATE UNIQUE INDEX "ErpParallelCheck_tenantId_runId_checkKind_revision_key" ON "ErpParallelCheck"("tenantId", "runId", "checkKind", "revision");

CREATE INDEX "ErpParallelVariance_tenantId_runId_varianceStatus_idx" ON "ErpParallelVariance"("tenantId", "runId", "varianceStatus");

CREATE UNIQUE INDEX "ErpParallelVariance_tenantId_checkId_lineCode_key" ON "ErpParallelVariance"("tenantId", "checkId", "lineCode");

CREATE UNIQUE INDEX "ErpParallelCertificate_tenantId_bookId_certificateHash_key" ON "ErpParallelCertificate"("tenantId", "bookId", "certificateHash");

CREATE INDEX "ErpCutoverDrill_tenantId_bookId_drillKind_createdAt_idx" ON "ErpCutoverDrill"("tenantId", "bookId", "drillKind", "createdAt");

CREATE UNIQUE INDEX "ErpCutoverDrill_tenantId_createKey_key" ON "ErpCutoverDrill"("tenantId", "createKey");

CREATE INDEX "ErpCutover_tenantId_bookId_cutoverStatus_idx" ON "ErpCutover"("tenantId", "bookId", "cutoverStatus");

CREATE UNIQUE INDEX "ErpCutover_tenantId_id_key" ON "ErpCutover"("tenantId", "id");

CREATE UNIQUE INDEX "ErpCutover_tenantId_bookId_cutoverNo_key" ON "ErpCutover"("tenantId", "bookId", "cutoverNo");

CREATE UNIQUE INDEX "ErpCutover_tenantId_createKey_key" ON "ErpCutover"("tenantId", "createKey");

CREATE INDEX "ErpCutoverDomain_tenantId_bookId_domain_domainState_idx" ON "ErpCutoverDomain"("tenantId", "bookId", "domain", "domainState");

CREATE UNIQUE INDEX "ErpCutoverDomain_tenantId_cutoverId_domain_key" ON "ErpCutoverDomain"("tenantId", "cutoverId", "domain");

CREATE INDEX "ErpCutoverItem_tenantId_taskId_idx" ON "ErpCutoverItem"("tenantId", "taskId");

CREATE UNIQUE INDEX "ErpCutoverItem_tenantId_cutoverId_itemCode_itemSubject_key" ON "ErpCutoverItem"("tenantId", "cutoverId", "itemCode", "itemSubject");

CREATE UNIQUE INDEX "ErpCutoverSignature_tenantId_cutoverId_capacity_signedHash_key" ON "ErpCutoverSignature"("tenantId", "cutoverId", "capacity", "signedHash");

CREATE UNIQUE INDEX "ErpNumberFloor_tenantId_bookId_floorCause_causeId_key" ON "ErpNumberFloor"("tenantId", "bookId", "floorCause", "causeId");

CREATE INDEX "ErpLostEffect_tenantId_bookId_effectState_idx" ON "ErpLostEffect"("tenantId", "bookId", "effectState");

CREATE INDEX "ErpLostEffect_tenantId_sourceReference_idx" ON "ErpLostEffect"("tenantId", "sourceReference");

CREATE UNIQUE INDEX "ErpLostEffect_tenantId_holdId_effectKind_effectReference_key" ON "ErpLostEffect"("tenantId", "holdId", "effectKind", "effectReference");

ALTER TABLE "ErpRehearsalWorkspace" ADD CONSTRAINT "ErpRehearsalWorkspace_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpMigrationPack" ADD CONSTRAINT "ErpMigrationPack_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpMigrationPart" ADD CONSTRAINT "ErpMigrationPart_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpMigrationPart" ADD CONSTRAINT "ErpMigrationPart_tenantId_packId_fkey" FOREIGN KEY ("tenantId", "packId") REFERENCES "ErpMigrationPack"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpMigrationRow" ADD CONSTRAINT "ErpMigrationRow_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpMigrationRow" ADD CONSTRAINT "ErpMigrationRow_tenantId_partId_fkey" FOREIGN KEY ("tenantId", "partId") REFERENCES "ErpMigrationPart"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpPayrollHistoryMonth" ADD CONSTRAINT "ErpPayrollHistoryMonth_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpParallelRun" ADD CONSTRAINT "ErpParallelRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpParallelCheck" ADD CONSTRAINT "ErpParallelCheck_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpParallelCheck" ADD CONSTRAINT "ErpParallelCheck_tenantId_runId_fkey" FOREIGN KEY ("tenantId", "runId") REFERENCES "ErpParallelRun"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpParallelVariance" ADD CONSTRAINT "ErpParallelVariance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpParallelVariance" ADD CONSTRAINT "ErpParallelVariance_tenantId_checkId_fkey" FOREIGN KEY ("tenantId", "checkId") REFERENCES "ErpParallelCheck"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpParallelCertificate" ADD CONSTRAINT "ErpParallelCertificate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverDrill" ADD CONSTRAINT "ErpCutoverDrill_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutover" ADD CONSTRAINT "ErpCutover_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverDomain" ADD CONSTRAINT "ErpCutoverDomain_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverDomain" ADD CONSTRAINT "ErpCutoverDomain_tenantId_cutoverId_fkey" FOREIGN KEY ("tenantId", "cutoverId") REFERENCES "ErpCutover"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverItem" ADD CONSTRAINT "ErpCutoverItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverItem" ADD CONSTRAINT "ErpCutoverItem_tenantId_cutoverId_fkey" FOREIGN KEY ("tenantId", "cutoverId") REFERENCES "ErpCutover"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverSignature" ADD CONSTRAINT "ErpCutoverSignature_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCutoverSignature" ADD CONSTRAINT "ErpCutoverSignature_tenantId_cutoverId_fkey" FOREIGN KEY ("tenantId", "cutoverId") REFERENCES "ErpCutover"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpNumberFloor" ADD CONSTRAINT "ErpNumberFloor_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpLostEffect" ADD CONSTRAINT "ErpLostEffect_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What each column may hold ─────────────────────────────────────────────
ALTER TABLE "ErpMigrationPack" ADD CONSTRAINT "ErpMigrationPack_shape" CHECK (
    "packStatus" IN ('STAGING', 'SIGNED', 'ACCEPTED', 'WITHDRAWN')
    AND "contract" = 'inflect-erp-migration/1' AND "sourceCurrency" IN ('BGN', 'EUR') AND "version" >= 1 AND "packNo" >= 1
    AND (("signedByUserId" IS NOT NULL) = ("signedAt" IS NOT NULL)) AND (("signedByUserId" IS NOT NULL) = ("manifestHash" IS NOT NULL))
    AND ("packStatus" NOT IN ('SIGNED', 'ACCEPTED') OR "signedByUserId" IS NOT NULL)
    AND (("packStatus" = 'ACCEPTED') = ("acceptedByUserId" IS NOT NULL AND "acceptedAt" IS NOT NULL AND "readingHash" IS NOT NULL))
    AND (("packStatus" = 'WITHDRAWN') = ("withdrawnByUserId" IS NOT NULL AND "withdrawnAt" IS NOT NULL AND "withdrawnCode" IS NOT NULL))
    AND ("acceptedByUserId" IS NULL OR "approvedAlone" = ("acceptedByUserId" = "signedByUserId"))
    AND ("manifestHash" IS NULL OR "manifestHash" ~ '^[0-9a-f]{64}$') AND ("readingHash" IS NULL OR "readingHash" ~ '^[0-9a-f]{64}$'));
ALTER TABLE "ErpMigrationPart" ADD CONSTRAINT "ErpMigrationPart_shape" CHECK (
    "rowKind" IN ('CUSTOMERS', 'SUPPLIERS', 'ITEMS', 'OPENING_BALANCES', 'OPEN_RECEIVABLES', 'OPEN_PAYABLES', 'JOURNAL_LINES', 'ASSETS', 'BANK_CUTOFFS', 'LEAVE_BALANCES', 'PAYROLL_YTD', 'STOCK_LAYERS')
    AND "partStatus" IN ('STAGED', 'LOADING', 'LOADED', 'APPROVED', 'WITHDRAWN')
    AND "rowCount" >= 0 AND "loadedThrough" >= 0 AND "loadedThrough" <= "rowCount" AND "version" >= 1
    AND ("partStatus" NOT IN ('LOADED', 'APPROVED') OR ("loadedByUserId" IS NOT NULL AND "loadedAt" IS NOT NULL AND "partHash" IS NOT NULL))
    AND (("partStatus" = 'APPROVED') = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL)));
ALTER TABLE "ErpMigrationRow" ADD CONSTRAINT "ErpMigrationRow_shape" CHECK (
    "rowKind" IN ('CUSTOMERS', 'SUPPLIERS', 'ITEMS', 'OPENING_BALANCES', 'OPEN_RECEIVABLES', 'OPEN_PAYABLES', 'JOURNAL_LINES', 'ASSETS', 'BANK_CUTOFFS', 'LEAVE_BALANCES', 'PAYROLL_YTD', 'STOCK_LAYERS')
    AND "rowStatus" IN ('WAITING', 'LOADED', 'HELD', 'SET_ASIDE')
    AND "lineNo" >= 1 AND "version" >= 1 AND "rowHash" ~ '^[0-9a-f]{64}$'
    AND ("rowStatus" <> 'HELD' OR "outcomeCode" IS NOT NULL)
    AND (("targetType" IS NULL) = ("targetId" IS NULL))
    AND (("rowStatus" = 'SET_ASIDE') = ("setAsideCode" IS NOT NULL AND "setAsideByUserId" IS NOT NULL AND "setAsideAt" IS NOT NULL))
    AND ("setAsideCode" IS NULL OR "setAsideCode" IN ('NOT_NEEDED', 'DUPLICATE_AT_SOURCE', 'ENTERED_BY_HAND', 'SOURCE_ERROR')));
ALTER TABLE "ErpPayrollHistoryMonth" ADD CONSTRAINT "ErpPayrollHistoryMonth_shape" CHECK (
    "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "figuresHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpParallelRun" ADD CONSTRAINT "ErpParallelRun_shape" CHECK (
    "runStatus" IN ('OPEN', 'SIGNED_OFF', 'ABANDONED') AND "version" >= 1 AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND (("runStatus" = 'SIGNED_OFF') = ("signedOffByUserId" IS NOT NULL AND "signedOffAt" IS NOT NULL AND "certificateHash" IS NOT NULL AND "certificateSeal" IS NOT NULL AND "certificateJson" IS NOT NULL))
    AND (("runStatus" = 'ABANDONED') = ("abandonedAt" IS NOT NULL)));
ALTER TABLE "ErpParallelCheck" ADD CONSTRAINT "ErpParallelCheck_shape" CHECK (
    "checkKind" IN ('SALES', 'PURCHASES', 'PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION', 'STOCK', 'TRIAL_BALANCE', 'VAT', 'BANK', 'CLOSE')
    AND "checkResult" IN ('MATCHES', 'DIFFERS') AND "revision" >= 1 AND "contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpParallelVariance" ADD CONSTRAINT "ErpParallelVariance_shape" CHECK (
    "varianceStatus" IN ('OPEN', 'EXPLAINED') AND "version" >= 1
    AND ("formerAmount" IS NULL OR "formerAmount" ~ '^-?[0-9]{1,18}$') AND ("erpAmount" IS NULL OR "erpAmount" ~ '^-?[0-9]{1,18}$')
    AND ("differenceAmount" IS NULL OR "differenceAmount" ~ '^-?[0-9]{1,18}$')
    AND (("varianceStatus" = 'EXPLAINED') = ("causeCode" IS NOT NULL AND "evidenceReference" IS NOT NULL AND "explainedByUserId" IS NOT NULL AND "explainedAt" IS NOT NULL))
    AND ("causeCode" IS NULL OR "causeCode" IN ('TIMING', 'ROUNDING', 'FORMER_SYSTEM_ERROR', 'SETUP_CORRECTED', 'DIFFERENT_RULE', 'NOT_BROUGHT_OVER')));
ALTER TABLE "ErpParallelCertificate" ADD CONSTRAINT "ErpParallelCertificate_shape" CHECK (
    "certificateHash" ~ '^[0-9a-f]{64}$' AND "certificateSeal" ~ '^[0-9a-f]{64}$' AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "ErpCutoverDrill" ADD CONSTRAINT "ErpCutoverDrill_shape" CHECK (
    "drillKind" IN ('NAP_OUTAGE', 'REJECTED_FILE', 'AUTHORIZED_FALLBACK', 'DEADLINE_TIMEOUT', 'SIGNER_LOST', 'RESTORE', 'SECOND_WRITER', 'ROLLBACK', 'CORRECTION', 'CAPACITY')
    AND "drillOutcome" IN ('PASSED', 'FAILED') AND "version" >= 1 AND "finishedAt" >= "startedAt"
    AND (("reviewedByUserId" IS NOT NULL) = ("reviewedAt" IS NOT NULL AND "reviewOutcome" IS NOT NULL))
    AND ("reviewOutcome" IS NULL OR "reviewOutcome" IN ('CONFIRMED', 'REFUSED'))
    AND ("reviewedByUserId" IS NULL OR "approvedAlone" = ("reviewedByUserId" = "recordedByUserId")));
ALTER TABLE "ErpCutover" ADD CONSTRAINT "ErpCutover_shape" CHECK (
    "cutoverStatus" IN ('PLANNED', 'FROZEN', 'ACTIVE', 'CLOSED', 'ABANDONED', 'RETURNED') AND "version" >= 1 AND "cutoverNo" >= 1
    AND (("frozenByUserId" IS NOT NULL) = ("frozenAt" IS NOT NULL))
    AND ("cutoverStatus" NOT IN ('FROZEN', 'ACTIVE', 'CLOSED') OR "frozenByUserId" IS NOT NULL)
    AND ("cutoverStatus" NOT IN ('ACTIVE', 'CLOSED') OR ("freezeHash" IS NOT NULL AND "freezeJson" IS NOT NULL))
    AND ("freezeHash" IS NULL OR "freezeHash" ~ '^[0-9a-f]{64}$')
    AND (("cutoverStatus" IN ('CLOSED', 'ABANDONED', 'RETURNED')) = ("endedByUserId" IS NOT NULL AND "endedAt" IS NOT NULL AND "endedCode" IS NOT NULL)));
ALTER TABLE "ErpCutoverDomain" ADD CONSTRAINT "ErpCutoverDomain_shape" CHECK (
    "domain" IN ('SALES', 'PAYMENTS', 'FILINGS', 'PAYROLL', 'STOCK') AND "domainState" IN ('PLANNED', 'FROZEN', 'NATIVE', 'RETURNED', 'ABANDONED') AND "version" >= 1
    AND (("domainState" IN ('NATIVE', 'RETURNED')) = ("nativeFrom" IS NOT NULL AND "nativeByUserId" IS NOT NULL AND "nativeAt" IS NOT NULL))
    AND (("domainState" = 'RETURNED') = ("returnedByUserId" IS NOT NULL AND "returnedAt" IS NOT NULL AND "returnedCode" IS NOT NULL)));
ALTER TABLE "ErpCutoverItem" ADD CONSTRAINT "ErpCutoverItem_shape" CHECK (
    "itemCode" IN ('MIGRATION_ACCEPTED', 'PARALLEL_CERTIFIED', 'DRILL', 'SERVICE_SIGN_OFF', 'DEADLINE_OWNER', 'RECEIPTS_RESOLVED', 'EFFECTS_SETTLED', 'NUMBERS_CONTINUE', 'QUEUES_DRAINED', 'CAPACITY_BUDGETED', 'BACKUP_RUNNING', 'RETENTION_DOCUMENTED', 'CRM_HANDOFF', 'CRM_DISCONNECT')
    AND "itemStatus" IN ('OPEN', 'DONE', 'NOT_NEEDED') AND "version" >= 1
    AND ("itemStatus" = 'OPEN' OR "systemChecked" OR ("answeredByUserId" IS NOT NULL AND "answeredAt" IS NOT NULL))
    AND ("itemStatus" <> 'DONE' OR "systemChecked" OR "evidenceReference" IS NOT NULL)
    AND ("backupUserId" IS NULL OR "backupUserId" IS DISTINCT FROM "ownerUserId"));
ALTER TABLE "ErpCutoverSignature" ADD CONSTRAINT "ErpCutoverSignature_shape" CHECK (
    "capacity" IN ('OWNER', 'CONTROLLER', 'ACCOUNTANT', 'PAYROLL_REVIEWER', 'TREASURY_APPROVER', 'OPERATIONS_LEAD', 'SECURITY_LEAD') AND "signedHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpNumberFloor" ADD CONSTRAINT "ErpNumberFloor_shape" CHECK ("floorCause" IN ('RESTORE', 'CUTOVER') AND "floorNumber" BETWEEN 0 AND 9999999999 AND "floorNumber" = trunc("floorNumber"));
ALTER TABLE "ErpLostEffect" ADD CONSTRAINT "ErpLostEffect_shape" CHECK (
    "effectKind" IN ('SALES_DOCUMENT', 'PAYMENT_BATCH', 'FILING', 'DECLARATION', 'REGISTER_RECORD') AND "effectState" IN ('OPEN', 'SETTLED') AND "version" >= 1
    AND ("effectKind" <> 'SALES_DOCUMENT' OR "documentNumber" IS NOT NULL)
    AND ("documentNumber" IS NULL OR ("documentNumber" BETWEEN 1 AND 9999999999 AND "documentNumber" = trunc("documentNumber")))
    AND (("effectState" = 'SETTLED') = ("settledCode" IS NOT NULL AND "settledByUserId" IS NOT NULL AND "settledAt" IS NOT NULL))
    AND ("settledCode" IS NULL OR "settledCode" IN ('RECORDED_AGAIN', 'CONFIRMED_ABSENT', 'SETTLED_OUTSIDE'))
    AND ("settledCode" IS DISTINCT FROM 'RECORDED_AGAIN' OR "settledTargetId" IS NOT NULL)
    AND ("settledCode" IS NULL OR "settledCode" = 'RECORDED_AGAIN' OR "evidenceReference" IS NOT NULL)
    AND ("settledCode" IS DISTINCT FROM 'RECORDED_AGAIN' OR "effectKind" <> 'PAYMENT_BATCH')
    AND (("recordedTargetId" IS NULL) = ("recordedByUserId" IS NULL)) AND (("recordedTargetId" IS NULL) = ("recordedAt" IS NULL))
    AND ("recordedTargetId" IS NULL OR ("settledCode" IS NOT DISTINCT FROM 'SETTLED_OUTSIDE' AND "effectKind" IN ('FILING', 'DECLARATION', 'REGISTER_RECORD'))));

-- A Bulgarian number has ten digits and an integer holds nine. A double holds
-- every whole number up to 9,999,999,999 exactly, and stays a plain number in
-- the code and in the audit trail, which a bigint would not.
ALTER TABLE "ErpSalesDocument" ALTER COLUMN "number" TYPE DOUBLE PRECISION;
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_number_whole" CHECK ("number" IS NULL OR ("number" <= 9999999999 AND "number" = trunc("number")));

-- The protocols of the VAT Act, article 117, are numbered the same way: ten
-- digits, and TEST before six of them in a rehearsal workspace.
ALTER TABLE "ErpSelfChargeProtocol" ALTER COLUMN "number" TYPE DOUBLE PRECISION;
ALTER TABLE "ErpSelfChargeProtocol" DROP CONSTRAINT "ErpSelfChargeProtocol_shape";
ALTER TABLE "ErpSelfChargeProtocol" ADD CONSTRAINT "ErpSelfChargeProtocol_shape"
    CHECK ("documentNumber" ~ '^([0-9]{10}|TEST[0-9]{6})$'
       AND "seriesPrefix" ~ '^([0-9]{0,9}|TEST)$'
       AND "number" BETWEEN 1 AND 9999999999 AND "number" = trunc("number")
       AND "protocolDay" >= "taxPointDay" AND "protocolDay" <= "taxPointDay" + 15
       AND "groundCode" IN ('SERVICE_FROM_EU', 'SERVICE_FROM_OUTSIDE_EU', 'GOODS_FROM_EU')
       AND "chargedRateBp" IN (2000, 900)
       AND char_length("supplyLabel") BETWEEN 1 AND 200
       AND "currency" ~ '^[A-Z]{3}$'
       AND "baseMinor" BETWEEN 1 AND 2000000000
       AND "vatMinor" BETWEEN 0 AND 2000000000
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "protocolStatus" IN ('ISSUED', 'VOIDED')
       AND (("protocolStatus" = 'VOIDED') = ("voidCode" IS NOT NULL AND "voidedAt" IS NOT NULL AND "voidedByUserId" IS NOT NULL))
       AND ("protocolStatus" = 'VOIDED' OR ("voidCode" IS NULL AND "voidedAt" IS NULL AND "voidedByUserId" IS NULL))
       AND ("voidCode" IS NULL OR "voidCode" IN ('ISSUED_IN_ERROR', 'SUPPLY_CANCELLED'))
       AND "version" >= 1);

-- A book takes each kind of record from one pack, is changed over once at a
-- time in each area, and keeps one month beside its former system once.
CREATE UNIQUE INDEX "ErpMigrationPart_one_per_book" ON "ErpMigrationPart"("tenantId", "bookId", "rowKind") WHERE "partStatus" <> 'WITHDRAWN';
CREATE UNIQUE INDEX "ErpCutoverDomain_one_live" ON "ErpCutoverDomain"("tenantId", "bookId", "domain") WHERE "domainState" IN ('PLANNED', 'FROZEN', 'NATIVE');
CREATE UNIQUE INDEX "ErpParallelRun_one_per_month" ON "ErpParallelRun"("tenantId", "periodId") WHERE "runStatus" <> 'ABANDONED';

-- ─── What never changes ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_cutover_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_NARGS > 0 AND erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), TG_ARGV) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_CUTOVER_FIXED: % is written once', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpRehearsalWorkspace" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed();
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpParallelCheck" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed();
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpParallelCertificate" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed();
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpCutoverSignature" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed();
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpNumberFloor" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed();
CREATE TRIGGER erp_cutover_fixed BEFORE UPDATE ON "ErpPayrollHistoryMonth" FOR EACH ROW EXECUTE FUNCTION erp_cutover_fixed('historyFigures');

-- Every other record starts in its first state at version 1, moves one
-- version at a time along its own steps, and keeps what it stands on.
-- Arguments: the status column, the first state, the steps, the columns that
-- never change, and those that are set once.
CREATE OR REPLACE FUNCTION erp_cutover_steps() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    was jsonb;
    now_ jsonb := to_jsonb(NEW);
    old_state text;
    new_state text;
    col text;
BEGIN
    new_state := COALESCE(now_ ->> TG_ARGV[0], '');
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR new_state <> TG_ARGV[1] THEN
            RAISE EXCEPTION 'ERP_CUTOVER_STEP: % starts at its first step', TG_TABLE_NAME;
        END IF;
        RETURN NEW;
    END IF;
    was := to_jsonb(OLD);
    IF TG_TABLE_NAME = 'ErpMigrationRow' AND erp_hr_only_rewraps(was, now_, ARRAY['migrationContent']) THEN
        RETURN NEW;
    END IF;
    FOREACH col IN ARRAY string_to_array(TG_ARGV[3], ',') LOOP
        IF (now_ -> col) IS DISTINCT FROM (was -> col) THEN
            RAISE EXCEPTION 'ERP_CUTOVER_FIXED: % of % is never rewritten', col, TG_TABLE_NAME;
        END IF;
    END LOOP;
    FOREACH col IN ARRAY string_to_array(TG_ARGV[4], ',') LOOP
        IF (was -> col) IS DISTINCT FROM 'null'::jsonb AND (now_ -> col) IS DISTINCT FROM (was -> col) THEN
            RAISE EXCEPTION 'ERP_CUTOVER_FIXED: % of % is set once', col, TG_TABLE_NAME;
        END IF;
    END LOOP;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CUTOVER_STEP: % moves one version at a time', TG_TABLE_NAME;
    END IF;
    old_state := COALESCE(was ->> TG_ARGV[0], '');
    IF new_state <> old_state AND NOT ((old_state || '>' || new_state) = ANY (string_to_array(TG_ARGV[2], ','))) THEN
        RAISE EXCEPTION 'ERP_CUTOVER_STEP: % does not go from % to %', TG_TABLE_NAME, old_state, new_state;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpMigrationPack" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('packStatus', 'STAGING', 'STAGING>SIGNED,STAGING>WITHDRAWN,SIGNED>ACCEPTED,SIGNED>WITHDRAWN', 'tenantId,bookId,packNo,contract,sourceLabel,sourceExportedAt,cutoverDay,sourceCurrency,createKey,createFingerprint,createdByUserId,createdAt', 'manifestJson,manifestHash,signedByUserId,signedAt');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpMigrationPart" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('partStatus', 'STAGED', 'STAGED>LOADING,STAGED>LOADED,STAGED>WITHDRAWN,LOADING>LOADED,LOADING>WITHDRAWN,LOADED>APPROVED,LOADED>WITHDRAWN', 'tenantId,packId,bookId,rowKind,createdAt', 'partHash,loadedByUserId,approvedByUserId');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpMigrationRow" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('rowStatus', 'WAITING', 'WAITING>LOADED,WAITING>HELD,HELD>LOADED,HELD>SET_ASIDE,LOADED>SET_ASIDE', 'tenantId,partId,bookId,rowKind,lineNo,sourceId,migrationContent,rowHash,createdAt', 'targetType,targetId');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpParallelRun" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('runStatus', 'OPEN', 'OPEN>SIGNED_OFF,OPEN>ABANDONED', 'tenantId,bookId,periodId,periodCode,formerSystemLabel,openedByUserId,createKey,createdAt', 'signedOffByUserId,signedOffAt,certificateHash,certificateSeal,certificateJson,abandonedAt');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpParallelVariance" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('varianceStatus', 'OPEN', 'OPEN>EXPLAINED', 'tenantId,runId,checkId,lineCode,formerAmount,erpAmount,differenceAmount,createdAt', 'causeCode,evidenceReference,explainedByUserId,explainedAt');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpCutoverDrill" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('reviewOutcome', '', '>CONFIRMED,>REFUSED', 'tenantId,bookId,drillKind,drillOutcome,startedAt,finishedAt,measuresJson,evidenceReference,attemptId,recordedByUserId,createKey,createdAt', 'reviewOutcome,reviewedByUserId,reviewedAt');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpCutover" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('cutoverStatus', 'PLANNED', 'PLANNED>FROZEN,PLANNED>ABANDONED,FROZEN>PLANNED,FROZEN>ACTIVE,FROZEN>ABANDONED,ACTIVE>CLOSED,ACTIVE>RETURNED', 'tenantId,bookId,cutoverNo,cutoverDay,formerSystemLabel,withCrm,createKey,createFingerprint,createdByUserId,createdAt', '');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpCutoverDomain" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('domainState', 'PLANNED', 'PLANNED>FROZEN,PLANNED>ABANDONED,FROZEN>PLANNED,FROZEN>NATIVE,FROZEN>ABANDONED,NATIVE>RETURNED', 'tenantId,cutoverId,bookId,domain,createdAt', 'nativeFrom,nativeByUserId,nativeAt');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpCutoverItem" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('itemStatus', 'OPEN', 'OPEN>DONE,OPEN>NOT_NEEDED,DONE>OPEN,NOT_NEEDED>OPEN', 'tenantId,cutoverId,bookId,itemCode,itemSubject,createdAt', 'taskId');
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpLostEffect" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('effectState', 'OPEN', 'OPEN>SETTLED', 'tenantId,holdId,bookId,effectKind,effectReference,sourceReference,documentNumber,happenedOn,createdAt', 'settledCode,settledTargetId,evidenceReference,settledByUserId,settledAt,recordedTargetId,recordedByUserId,recordedAt');

-- One person deciding alone stays marked, and only where the owner allows it.
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpMigrationPack" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpParallelRun" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCutoverDrill" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();

-- A workspace is said to rehearse before it has any book, and never later:
-- a real book must not become a rehearsal, nor the other way round.
CREATE OR REPLACE FUNCTION erp_rehearsal_first() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpBook" WHERE "tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_REHEARSAL_HAS_BOOKS: a workspace rehearses from its first book on';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_rehearsal_first BEFORE INSERT ON "ErpRehearsalWorkspace" FOR EACH ROW EXECUTE FUNCTION erp_rehearsal_first();

-- Rows are staged only while the pack is not signed, so what was signed is
-- what is loaded.
CREATE OR REPLACE FUNCTION erp_migration_row_staged() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    p record;
BEGIN
    SELECT k."packStatus", t."bookId", t."rowKind" INTO p
      FROM "ErpMigrationPart" t JOIN "ErpMigrationPack" k ON k."tenantId" = t."tenantId" AND k."id" = t."packId"
     WHERE t."tenantId" = NEW."tenantId" AND t."id" = NEW."partId";
    IF NOT FOUND OR p."bookId" <> NEW."bookId" OR p."rowKind" <> NEW."rowKind" THEN
        RAISE EXCEPTION 'ERP_MIGRATION_CROSS_TENANT: a row belongs to a part of its own book and kind';
    END IF;
    IF p."packStatus" <> 'STAGING' THEN
        RAISE EXCEPTION 'ERP_MIGRATION_SIGNED: a signed pack takes no more rows';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_migration_row_staged BEFORE INSERT ON "ErpMigrationRow" FOR EACH ROW EXECUTE FUNCTION erp_migration_row_staged();

-- ERP acts for a book in an area only when the owner and the controller
-- signed the frozen records, never in a rehearsal, and from the cutover day.
CREATE OR REPLACE FUNCTION erp_cutover_domain_native() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    c record;
BEGIN
    SELECT "cutoverDay", "cutoverStatus", "freezeHash", "bookId" INTO c
      FROM "ErpCutover" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."cutoverId";
    IF NOT FOUND OR c."bookId" <> NEW."bookId" THEN
        RAISE EXCEPTION 'ERP_CUTOVER_CROSS_TENANT: an area is changed over by a cutover of its own book';
    END IF;
    IF NEW."domainState" <> 'NATIVE' OR (TG_OP = 'UPDATE' AND OLD."domainState" = 'NATIVE') THEN
        RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpRehearsalWorkspace" WHERE "tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_REHEARSAL_WORKSPACE: a rehearsal never becomes the real books';
    END IF;
    IF c."freezeHash" IS NULL OR c."cutoverStatus" NOT IN ('FROZEN', 'ACTIVE') OR NEW."nativeFrom" <> c."cutoverDay" THEN
        RAISE EXCEPTION 'ERP_CUTOVER_NOT_FROZEN: an area changes over on frozen records, from the cutover day';
    END IF;
    IF (SELECT count(DISTINCT "capacity") FROM "ErpCutoverSignature"
         WHERE "tenantId" = NEW."tenantId" AND "cutoverId" = NEW."cutoverId" AND "capacity" IN ('OWNER', 'CONTROLLER')
           AND "signedHash" = c."freezeHash") < 2 THEN
        RAISE EXCEPTION 'ERP_CUTOVER_NOT_SIGNED: the owner and the controller sign first';
    END IF;
    IF (SELECT count(DISTINCT "signedByUserId") FROM "ErpCutoverSignature"
         WHERE "tenantId" = NEW."tenantId" AND "cutoverId" = NEW."cutoverId" AND "capacity" IN ('OWNER', 'CONTROLLER')
           AND "signedHash" = c."freezeHash") < 2 AND NOT erp_close_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
        RAISE EXCEPTION 'ERP_CUTOVER_TWO_PEOPLE: the owner and the controller are two people';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cutover_domain_native BEFORE INSERT OR UPDATE ON "ErpCutoverDomain" FOR EACH ROW EXECUTE FUNCTION erp_cutover_domain_native();

-- The former system's last number is stated on its own line, whole and up to ten digits.
ALTER TABLE "ErpCutoverItem" ADD CONSTRAINT "ErpCutoverItem_last_number" CHECK (
    "formerLastNumber" IS NULL
    OR ("itemCode" = 'NUMBERS_CONTINUE' AND "formerLastNumber" BETWEEN 0 AND 9999999999 AND "formerLastNumber" = trunc("formerLastNumber")));

-- ERP becomes the issuer of a book's sales only after that cutover.
CREATE OR REPLACE FUNCTION erp_issuer_route_authority() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."issuer" = 'NATIVE_ERP'
       AND NOT EXISTS (SELECT 1 FROM "ErpRehearsalWorkspace" WHERE "tenantId" = NEW."tenantId")
       AND NOT EXISTS (SELECT 1 FROM "ErpCutoverDomain" WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId"
                          AND "domain" = 'SALES' AND "domainState" = 'NATIVE' AND "nativeFrom" <= NEW."effectiveFrom") THEN
        RAISE EXCEPTION 'ERP_ROUTE_NEEDS_CUTOVER: ERP issues for a book only after its cutover';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_issuer_route_authority BEFORE INSERT ON "ErpIssuerRoute" FOR EACH ROW EXECUTE FUNCTION erp_issuer_route_authority();

-- ─── Who may touch the rows ────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpRehearsalWorkspace", "ErpMigrationPack", "ErpMigrationPart", "ErpMigrationRow", "ErpPayrollHistoryMonth", "ErpParallelRun", "ErpParallelCheck", "ErpParallelVariance", "ErpParallelCertificate", "ErpCutoverDrill", "ErpCutover", "ErpCutoverDomain", "ErpCutoverItem", "ErpCutoverSignature", "ErpNumberFloor", "ErpLostEffect" TO app_user;
        REVOKE DELETE ON "ErpRehearsalWorkspace", "ErpMigrationPack", "ErpMigrationPart", "ErpMigrationRow", "ErpPayrollHistoryMonth", "ErpParallelRun", "ErpParallelCheck", "ErpParallelVariance", "ErpParallelCertificate", "ErpCutoverDrill", "ErpCutover", "ErpCutoverDomain", "ErpCutoverItem", "ErpCutoverSignature", "ErpNumberFloor", "ErpLostEffect" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpRehearsalWorkspace', 'ErpMigrationPack', 'ErpMigrationPart', 'ErpMigrationRow', 'ErpPayrollHistoryMonth', 'ErpParallelRun', 'ErpParallelCheck', 'ErpParallelVariance', 'ErpParallelCertificate', 'ErpCutoverDrill', 'ErpCutover', 'ErpCutoverDomain', 'ErpCutoverItem', 'ErpCutoverSignature', 'ErpNumberFloor', 'ErpLostEffect']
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

-- ─── An opening journal carries one line per open item ─────────────────────
-- A company brings more open items than a day's entry has lines, so an
-- opening, and the reversal of one, may carry 5,000 lines instead of 200. No
-- other term of either check changes.
ALTER TABLE "ErpJournal" DROP CONSTRAINT "ErpJournal_shape";
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_shape"
    CHECK ("currency" ~ '^[A-Z]{3}$'
       AND "totalMinor" BETWEEN 1 AND 2000000000
       AND "lineCount" BETWEEN 2 AND (CASE WHEN "kind" IN ('OPENING', 'REVERSAL') THEN 5000 ELSE 200 END)
       AND ("memo" IS NULL OR char_length("memo") <= 500)
       AND char_length("commandKey") BETWEEN 1 AND 240
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND ("number" IS NULL OR "number" >= 1)
       AND (("status" = 'POSTED') = ("number" IS NOT NULL AND "postedAt" IS NOT NULL))
       AND (("status" = 'DISCARDED') = ("discardedAt" IS NOT NULL))
       AND (("kind" = 'REVERSAL') = ("reversesJournalId" IS NOT NULL))
       AND ("kind" <> 'REVERSAL' OR "restricted")
       AND ("reversesJournalId" IS NULL OR "reversesJournalId" <> "id")
       AND ("correctsJournalId" IS NULL OR "correctsJournalId" <> "id")
       AND ("controlTotalsJson" IS NULL OR "kind" = 'OPENING')
       AND ("status" <> 'POSTED' OR NOT "restricted"
            OR ("approvedByUserId" IS NOT NULL AND ("approvedByUserId" IS NOT DISTINCT FROM "draftedByUserId") = "approvedAlone"))
       AND ("kind" = 'REVERSAL' OR NOT "approvedAlone")
       AND "version" >= 1);

ALTER TABLE "ErpJournalLine" DROP CONSTRAINT "ErpJournalLine_shape";
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 5000
       AND "debitMinor" BETWEEN 0 AND 2000000000
       AND "creditMinor" BETWEEN 0 AND 2000000000
       AND ("debitMinor" > 0) <> ("creditMinor" > 0)
       AND "amountMinor" BETWEEN 1 AND 2000000000
       AND "lineCurrency" ~ '^[A-Z]{3}$'
       AND "rate" ~ '^(0|[1-9][0-9]{0,5})(\.[0-9]{1,9})?$'
       AND "rate" ~ '[1-9]'
       AND (("counterpartyKind" IS NULL AND "customerId" IS NULL AND "supplierId" IS NULL)
         OR ("counterpartyKind" = 'CUSTOMER' AND "customerId" IS NOT NULL AND "supplierId" IS NULL)
         OR ("counterpartyKind" = 'SUPPLIER' AND "supplierId" IS NOT NULL AND "customerId" IS NULL))
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 60)
       AND ("memo" IS NULL OR char_length("memo") <= 300));
