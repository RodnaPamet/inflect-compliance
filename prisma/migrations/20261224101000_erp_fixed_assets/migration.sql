-- Inflect Business P18.1: the fixed-asset register, its schedules and the
-- monthly depreciation batches.
--
-- Also the setting that decides whether the books of a company need a second
-- person to approve assets, month closes and annual statements.
--
-- Additive: new tables only. FORWARD-ONLY: a rollback of the application
-- leaves them unread. Statuses are text held by CHECKs.

CREATE TABLE "ErpCloseApproverSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "secondApprover" BOOLEAN NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCloseApproverSetting_pkey" PRIMARY KEY ("id")
);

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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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

CREATE UNIQUE INDEX "ErpCloseApproverSetting_tenantId_bookId_revision_key" ON "ErpCloseApproverSetting"("tenantId", "bookId", "revision");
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

ALTER TABLE "ErpCloseApproverSetting" ADD CONSTRAINT "ErpCloseApproverSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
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
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_two_people" CHECK ("approvedAlone" = COALESCE("approvedByUserId" = "preparedByUserId", false));
ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposed" CHECK (("assetStatus" = 'DISPOSED') = ("disposedOn" IS NOT NULL));
ALTER TABLE "FixedAssetComponent" ADD CONSTRAINT "FixedAssetComponent_shape" CHECK ("costMinor" > 0 AND "componentNo" >= 1);
ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_shape" CHECK ("schedulePurpose" IN ('BOOK','TAX') AND "depreciationMethod" = 'STRAIGHT_LINE' AND "revision" >= 1 AND "depreciableMinor" >= 0 AND "residualMinor" >= 0 AND "priorDepreciatedMinor" >= 0 AND "firstPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "FixedAssetSchedule" ADD CONSTRAINT "FixedAssetSchedule_measure" CHECK (("schedulePurpose" = 'BOOK' AND "lifeMonths" IS NOT NULL AND "lifeMonths" >= 1 AND "annualRateBp" IS NULL) OR ("schedulePurpose" = 'TAX' AND "annualRateBp" IS NOT NULL AND "annualRateBp" BETWEEN 1 AND 10000 AND "taxCategory" IS NOT NULL AND "rulesetVersion" IS NOT NULL));
ALTER TABLE "FixedAssetAllocation" ADD CONSTRAINT "FixedAssetAllocation_shape" CHECK ("revision" >= 1 AND "fromPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_shape" CHECK ("eventKind" IN ('TRANSFER','IMPAIRMENT','ESTIMATE','DISPOSAL') AND "eventStatus" IN ('PROPOSED','APPROVED','REJECTED','WITHDRAWN') AND "eventNo" >= 1);
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_decided" CHECK (("eventStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "FixedAssetEvent" ADD CONSTRAINT "FixedAssetEvent_two_people" CHECK (("eventStatus" <> 'APPROVED' OR "decidedByUserId" IS NOT NULL) AND "approvedAlone" = COALESCE("eventStatus" = 'APPROVED' AND "decidedByUserId" = "proposedByUserId", false));
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_shape" CHECK ("runStatus" IN ('PREPARED','POSTED','DISCARDED') AND "runNo" >= 1 AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_approved" CHECK (("runStatus" = 'POSTED') = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "ErpDepreciationRun" ADD CONSTRAINT "ErpDepreciationRun_two_people" CHECK ("approvedAlone" = COALESCE("approvedByUserId" = "preparedByUserId", false));
ALTER TABLE "ErpDepreciationLine" ADD CONSTRAINT "ErpDepreciationLine_shape" CHECK ("schedulePurpose" IN ('BOOK','TAX') AND "amountMinor" <> 0 AND "cumulativeMinor" >= 0);

-- ─── Guards ────────────────────────────────────────────────────────────────
-- What an approval may rest on: a posted journal of the book, entered by the
-- register for this very record.
CREATE OR REPLACE FUNCTION erp_fixed_asset_journal_of(p_tenant text, p_book text, p_journal text, p_kind text, p_source text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
         WHERE j."id" = p_journal AND j."tenantId" = p_tenant AND j."bookId" = p_book AND j."status" = 'POSTED'
           AND s."sourceSystem" = 'ERP_ASSETS' AND s."documentType" = p_kind AND s."sourceId" = p_source);
$$;

-- ─── One person or two ─────────────────────────────────────────────────────
-- A book needs a second person until its owner says otherwise: the newest
-- setting decides, and no setting means two. A record one person both prepared
-- and approved says so for good (the _two_people CHECKs), and is refused where
-- the book needs two.
CREATE OR REPLACE FUNCTION erp_close_one_person_allowed(tenant text, book text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT NOT a."secondApprover" FROM "ErpCloseApproverSetting" a
                      WHERE a."tenantId" = tenant AND a."bookId" = book ORDER BY a."revision" DESC LIMIT 1), false);
$$;

CREATE OR REPLACE FUNCTION erp_close_one_person_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."approvedAlone" AND (TG_OP = 'INSERT' OR NOT OLD."approvedAlone")
       AND NOT erp_close_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
        RAISE EXCEPTION 'ERP_CLOSE_SELF_APPROVAL: this book needs a second person';
    END IF;
    RETURN NEW;
END;
$$;

-- A change of the setting is a new row, one revision at a time.
CREATE OR REPLACE FUNCTION erp_close_approver_setting_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_CLOSE_APPROVER_SETTING_FIXED: a setting is never changed, a new one follows it';
    END IF;
    IF NEW."revision" <> COALESCE((SELECT MAX(a."revision") FROM "ErpCloseApproverSetting" a WHERE a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId"), 0) + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_APPROVER_SETTING_FIXED: the next revision follows the newest';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_close_approver_setting_guard BEFORE INSERT OR UPDATE ON "ErpCloseApproverSetting" FOR EACH ROW EXECUTE FUNCTION erp_close_approver_setting_guard();

CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "FixedAsset" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "FixedAssetEvent" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpDepreciationRun" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();

CREATE OR REPLACE FUNCTION erp_asset_class_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['label', 'costAccount', 'accumulatedAccount', 'expenseAccount', 'impairmentAccount', 'gainAccount', 'lossAccount',
                           'usefulLifeMonths', 'taxCategory', 'classStatus', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."classStatus" <> 'ACTIVE' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_ASSET_CLASS_FIXED: a class starts in use';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_ASSET_CLASS_FIXED: a class keeps its book and code';
    END IF;
    IF OLD."classStatus" = 'RETIRED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_CLASS_FIXED: a retired class is final, and versions move by one';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_asset_class_guard BEFORE INSERT OR UPDATE ON "ErpAssetClass" FOR EACH ROW EXECUTE FUNCTION erp_asset_class_guard();

CREATE OR REPLACE FUNCTION erp_fixed_asset_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['assetStatus', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'capitalizationJournalId', 'disposedOn', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
    net bigint;
    used bigint;
    parts integer;
    total bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."assetStatus" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."capitalizationJournalId" IS NOT NULL OR NEW."submittedAt" IS NOT NULL OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset starts as a draft';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpAssetClass" c WHERE c."id" = NEW."classId" AND c."tenantId" = NEW."tenantId" AND c."bookId" = NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_ASSET_FIXED: the class is of the same book';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset is withdrawn and drafted again, never rewritten';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: versions move by one';
    END IF;
    IF NOT ((OLD."assetStatus" = 'DRAFT' AND NEW."assetStatus" IN ('PENDING_APPROVAL', 'WITHDRAWN'))
         OR (OLD."assetStatus" = 'PENDING_APPROVAL' AND NEW."assetStatus" IN ('ACTIVE', 'REJECTED', 'WITHDRAWN'))
         OR (OLD."assetStatus" = 'ACTIVE' AND NEW."assetStatus" = 'DISPOSED')) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset moves only forward';
    END IF;
    IF (OLD."submittedAt" IS NOT NULL AND NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt")
       OR (NEW."assetStatus" <> 'ACTIVE' AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"
           OR NEW."capitalizationJournalId" IS DISTINCT FROM OLD."capitalizationJournalId")) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an approval is recorded once';
    END IF;
    IF (NEW."assetStatus" IN ('REJECTED', 'WITHDRAWN')) IS DISTINCT FROM (NEW."closedCode" IS NOT NULL AND NEW."closedByUserId" IS NOT NULL AND NEW."closedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: closing an asset says why and by whom';
    END IF;

    -- What is capitalised from one bill or journal line never exceeds it. The
    -- lock orders two requests for the same last euro.
    IF NEW."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE') AND NEW."sourceKind" <> 'OPENING' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        IF NEW."sourceKind" = 'SUPPLIER_BILL' THEN
            SELECT b."netMinor" INTO net FROM "ErpSupplierBill" b JOIN "ErpJournal" j ON j."id" = b."journalId"
             WHERE b."id" = NEW."sourceBillId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId" AND b."status" = 'APPROVED' AND j."status" = 'POSTED';
            SELECT coalesce(sum(a."costMinor"), 0) INTO used FROM "FixedAsset" a
             WHERE a."tenantId" = NEW."tenantId" AND a."sourceBillId" = NEW."sourceBillId" AND a."id" <> NEW."id" AND a."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE', 'DISPOSED');
        ELSE
            SELECT sum(coalesce(l."debitMinor", 0)::bigint - coalesce(l."creditMinor", 0)) INTO net
              FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" c ON c."id" = l."accountId"
             WHERE j."id" = NEW."sourceJournalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND c."code" = NEW."sourceAccount";
            SELECT coalesce(sum(a."costMinor"), 0) INTO used FROM "FixedAsset" a
             WHERE a."tenantId" = NEW."tenantId" AND a."sourceJournalId" = NEW."sourceJournalId" AND a."sourceAccount" = NEW."sourceAccount" AND a."id" <> NEW."id"
               AND a."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE', 'DISPOSED');
        END IF;
        IF net IS NULL OR used + NEW."costMinor" > net THEN
            RAISE EXCEPTION 'ERP_ASSET_ABOVE_SOURCE: more is capitalised than its purchase';
        END IF;
    END IF;

    IF NEW."assetStatus" = 'ACTIVE' THEN
        SELECT count(*), coalesce(sum("costMinor"), 0) INTO parts, total FROM "FixedAssetComponent" WHERE "assetId" = NEW."id";
        IF parts = 0 OR total <> NEW."costMinor"
           OR (SELECT count(*) FROM "FixedAssetSchedule" WHERE "assetId" = NEW."id" AND "revision" = 1) <> 2 * parts
           OR NOT EXISTS (SELECT 1 FROM "FixedAssetAllocation" WHERE "assetId" = NEW."id" AND "revision" = 1) THEN
            RAISE EXCEPTION 'ERP_ASSET_INCOMPLETE: components add up to the cost, and each has both schedules';
        END IF;
        IF NEW."sourceKind" = 'OPENING' OR NEW."sourceAccount" = NEW."accountsJson" ->> 'costAccount' THEN
            IF NEW."capitalizationJournalId" IS NOT NULL THEN
                RAISE EXCEPTION 'ERP_ASSET_JOURNAL: this asset posts nothing';
            END IF;
        ELSIF NOT erp_fixed_asset_journal_of(NEW."tenantId", NEW."bookId", NEW."capitalizationJournalId", 'FIXED_ASSET', NEW."id") THEN
            RAISE EXCEPTION 'ERP_ASSET_JOURNAL: an approved asset names its own posted journal';
        END IF;
    END IF;
    IF NEW."assetStatus" = 'DISPOSED' AND NOT EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e WHERE e."assetId" = NEW."id" AND e."eventKind" = 'DISPOSAL' AND e."eventStatus" = 'APPROVED' AND e."effectiveOn" = NEW."disposedOn") THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset is disposed of by an approved disposal';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_fixed_asset_guard BEFORE INSERT OR UPDATE ON "FixedAsset" FOR EACH ROW EXECUTE FUNCTION erp_fixed_asset_guard();

-- Components, schedules and allocations are written once: the first set with
-- the draft, every later revision by an approved change.
CREATE OR REPLACE FUNCTION erp_fixed_asset_component_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: a component is written once';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "FixedAsset" a WHERE a."id" = NEW."assetId" AND a."tenantId" = NEW."tenantId" AND a."assetStatus" = 'DRAFT') THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: components come with the draft';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_fixed_asset_component_guard BEFORE INSERT OR UPDATE ON "FixedAssetComponent" FOR EACH ROW EXECUTE FUNCTION erp_fixed_asset_component_guard();

CREATE OR REPLACE FUNCTION erp_fixed_asset_schedule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    cost integer;
    newest integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: a schedule is revised by a new one';
    END IF;
    SELECT c."costMinor" INTO cost FROM "FixedAssetComponent" c WHERE c."id" = NEW."componentId" AND c."assetId" = NEW."assetId" AND c."tenantId" = NEW."tenantId";
    IF cost IS NULL OR NEW."depreciableMinor"::bigint + NEW."residualMinor" + NEW."priorDepreciatedMinor" <> cost THEN
        RAISE EXCEPTION 'ERP_ASSET_SCHEDULE: a schedule accounts for its component''s whole cost';
    END IF;
    SELECT coalesce(max(s."revision"), 0) INTO newest FROM "FixedAssetSchedule" s WHERE s."componentId" = NEW."componentId" AND s."schedulePurpose" = NEW."schedulePurpose";
    IF NEW."revision" <> newest + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_SCHEDULE: revisions follow one another';
    END IF;
    IF NEW."revision" = 1 THEN
        IF NEW."eventId" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "FixedAsset" a WHERE a."id" = NEW."assetId" AND a."assetStatus" = 'DRAFT') THEN
            RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: the first schedules come with the draft';
        END IF;
    ELSIF NOT EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e WHERE e."id" = NEW."eventId" AND e."assetId" = NEW."assetId" AND e."eventStatus" = 'APPROVED' AND e."eventKind" IN ('IMPAIRMENT', 'ESTIMATE')) THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: a later schedule comes from an approved change';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_fixed_asset_schedule_guard BEFORE INSERT OR UPDATE ON "FixedAssetSchedule" FOR EACH ROW EXECUTE FUNCTION erp_fixed_asset_schedule_guard();

CREATE OR REPLACE FUNCTION erp_fixed_asset_allocation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    newest integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: an allocation is revised by a new one';
    END IF;
    IF (SELECT sum((s ->> 'shareBp')::integer) FROM jsonb_array_elements(NEW."sharesJson") s) IS DISTINCT FROM 10000 THEN
        RAISE EXCEPTION 'ERP_ASSET_SHARES: shares add up to 10000';
    END IF;
    SELECT coalesce(max(r."revision"), 0) INTO newest FROM "FixedAssetAllocation" r WHERE r."assetId" = NEW."assetId";
    IF NEW."revision" <> newest + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: revisions follow one another';
    END IF;
    IF NEW."revision" = 1 THEN
        IF NEW."eventId" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "FixedAsset" a WHERE a."id" = NEW."assetId" AND a."tenantId" = NEW."tenantId" AND a."assetStatus" = 'DRAFT') THEN
            RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: the first allocation comes with the draft';
        END IF;
    ELSIF NOT EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e WHERE e."id" = NEW."eventId" AND e."assetId" = NEW."assetId" AND e."tenantId" = NEW."tenantId" AND e."eventStatus" = 'APPROVED' AND e."eventKind" = 'TRANSFER') THEN
        RAISE EXCEPTION 'ERP_ASSET_WRITTEN_ONCE: a later allocation comes from an approved transfer';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_fixed_asset_allocation_guard BEFORE INSERT OR UPDATE ON "FixedAssetAllocation" FOR EACH ROW EXECUTE FUNCTION erp_fixed_asset_allocation_guard();

CREATE OR REPLACE FUNCTION erp_fixed_asset_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['eventStatus', 'journalId', 'decidedByUserId', 'approvedAlone', 'decidedAt', 'closedCode', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."eventStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."journalId" IS NOT NULL OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_ASSET_CHANGE_FIXED: a change starts undecided';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "FixedAsset" a WHERE a."id" = NEW."assetId" AND a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId" AND a."assetStatus" = 'ACTIVE') THEN
            RAISE EXCEPTION 'ERP_ASSET_CHANGE_FIXED: only an asset in the register changes';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_ASSET_CHANGE_FIXED: a change is decided, never rewritten';
    END IF;
    IF OLD."eventStatus" <> 'PROPOSED' OR NEW."eventStatus" = 'PROPOSED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_CHANGE_FIXED: a change is decided once';
    END IF;
    IF (NEW."eventStatus" = 'APPROVED') = (NEW."closedCode" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_ASSET_CHANGE_FIXED: closing a change says why';
    END IF;
    IF NEW."eventStatus" = 'APPROVED' AND NEW."eventKind" IN ('IMPAIRMENT', 'DISPOSAL') THEN
        IF NOT erp_fixed_asset_journal_of(NEW."tenantId", NEW."bookId", NEW."journalId", 'ASSET_CHANGE', NEW."id") THEN
            RAISE EXCEPTION 'ERP_ASSET_JOURNAL: this change names its own posted journal';
        END IF;
    ELSIF NEW."journalId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_ASSET_JOURNAL: this change posts nothing';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_fixed_asset_event_guard BEFORE INSERT OR UPDATE ON "FixedAssetEvent" FOR EACH ROW EXECUTE FUNCTION erp_fixed_asset_event_guard();

CREATE OR REPLACE FUNCTION erp_depreciation_run_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['runStatus', 'journalId', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
    book bigint;
    tax bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."runStatus" <> 'PREPARED' OR NEW."version" <> 1 OR NEW."journalId" IS NOT NULL OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: a batch starts prepared';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: a batch is prepared again, never rewritten';
    END IF;
    IF OLD."runStatus" <> 'PREPARED' OR NEW."runStatus" = 'PREPARED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: a batch is decided once';
    END IF;
    IF NEW."runStatus" = 'DISCARDED' THEN
        IF NEW."closedCode" IS NULL OR NEW."closedByUserId" IS NULL OR NEW."closedAt" IS NULL OR NEW."journalId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: discarding a batch says why and by whom';
        END IF;
        RETURN NEW;
    END IF;
    SELECT coalesce(sum("amountMinor") FILTER (WHERE "schedulePurpose" = 'BOOK'), 0), coalesce(sum("amountMinor") FILTER (WHERE "schedulePurpose" = 'TAX'), 0)
      INTO book, tax FROM "ErpDepreciationLine" WHERE "runId" = NEW."id";
    IF book <> NEW."bookTotalMinor" OR tax <> NEW."taxTotalMinor" OR book + tax = 0 THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_TOTALS: the lines add up to the batch';
    END IF;
    IF book = 0 THEN
        IF NEW."journalId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_ASSET_JOURNAL: a batch for tax alone posts nothing';
        END IF;
    ELSIF NOT erp_fixed_asset_journal_of(NEW."tenantId", NEW."bookId", NEW."journalId", 'DEPRECIATION', NEW."id")
       OR (SELECT sum(l."debitMinor") FROM "ErpJournalLine" l WHERE l."journalId" = NEW."journalId") IS DISTINCT FROM book THEN
        RAISE EXCEPTION 'ERP_ASSET_JOURNAL: a batch names its own posted journal, of the same amount';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (
            SELECT l."componentId", l."schedulePurpose", sum(l."amountMinor") AS charged
              FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" r ON r."id" = l."runId"
             WHERE (r."id" = NEW."id" OR r."runStatus" = 'POSTED')
               AND l."componentId" IN (SELECT n."componentId" FROM "ErpDepreciationLine" n WHERE n."runId" = NEW."id")
             GROUP BY l."componentId", l."schedulePurpose") t
          JOIN "FixedAssetComponent" c ON c."id" = t."componentId"
          JOIN "FixedAssetSchedule" s ON s."componentId" = t."componentId" AND s."schedulePurpose" = t."schedulePurpose" AND s."revision" = 1
         WHERE t.charged + s."priorDepreciatedMinor" > c."costMinor") THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_ABOVE_COST: a component is charged at most its cost';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_depreciation_run_guard BEFORE INSERT OR UPDATE ON "ErpDepreciationRun" FOR EACH ROW EXECUTE FUNCTION erp_depreciation_run_guard();

CREATE OR REPLACE FUNCTION erp_depreciation_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: a charge is written once';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "ErpDepreciationRun" r
          JOIN "FixedAsset" a ON a."id" = NEW."assetId" AND a."tenantId" = r."tenantId" AND a."bookId" = r."bookId" AND a."assetStatus" = 'ACTIVE'
          JOIN "FixedAssetComponent" c ON c."id" = NEW."componentId" AND c."assetId" = a."id"
         WHERE r."id" = NEW."runId" AND r."tenantId" = NEW."tenantId" AND r."periodCode" = NEW."periodCode" AND r."runStatus" = 'PREPARED') THEN
        RAISE EXCEPTION 'ERP_DEPRECIATION_FIXED: a charge is of an asset in the register, in its own prepared batch';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_depreciation_line_guard BEFORE INSERT OR UPDATE ON "ErpDepreciationLine" FOR EACH ROW EXECUTE FUNCTION erp_depreciation_line_guard();

CREATE UNIQUE INDEX "ErpDepreciationRun_one_prepared" ON "ErpDepreciationRun"("tenantId", "bookId", "periodCode") WHERE "runStatus" = 'PREPARED';

-- ─── Grants: nothing here is ever deleted by the application ───────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpCloseApproverSetting", "ErpAssetClass", "FixedAsset", "FixedAssetComponent", "FixedAssetSchedule", "FixedAssetAllocation", "FixedAssetEvent", "ErpDepreciationRun", "ErpDepreciationLine" TO app_user;
        REVOKE DELETE ON "ErpCloseApproverSetting", "ErpAssetClass", "FixedAsset", "FixedAssetComponent", "FixedAssetSchedule", "FixedAssetAllocation", "FixedAssetEvent", "ErpDepreciationRun", "ErpDepreciationLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpCloseApproverSetting', 'ErpAssetClass', 'FixedAsset', 'FixedAssetComponent', 'FixedAssetSchedule', 'FixedAssetAllocation', 'FixedAssetEvent', 'ErpDepreciationRun', 'ErpDepreciationLine']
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
