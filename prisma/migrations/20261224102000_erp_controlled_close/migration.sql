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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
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
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_status" CHECK ("closeStatus" IN ('OPEN','PROVISIONAL','LOCKED','REOPENED') AND "revision" >= 1 AND "version" >= 1 AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_frozen" CHECK ("closeStatus" NOT IN ('PROVISIONAL','LOCKED','REOPENED') OR ("snapshotNo" IS NOT NULL AND "frozenHash" IS NOT NULL AND "frozenAt" IS NOT NULL AND "frozenByUserId" IS NOT NULL));
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_locked" CHECK (("closeStatus" IN ('LOCKED','REOPENED')) = ("lockedByUserId" IS NOT NULL AND "lockedAt" IS NOT NULL AND "lockedPeriodVersion" IS NOT NULL));
ALTER TABLE "ErpCloseRun" ADD CONSTRAINT "ErpCloseRun_two_people" CHECK ("approvedAlone" = COALESCE("lockedByUserId" = "frozenByUserId", false));
ALTER TABLE "ErpCloseItem" ADD CONSTRAINT "ErpCloseItem_shape" CHECK ("itemKind" IN ('SOURCE','STEP') AND "itemStatus" IN ('OPEN','SIGNED','STALE','NOT_APPLICABLE') AND ("itemStatus" <> 'SIGNED' OR ("signedWatermark" IS NOT NULL AND "signedByUserId" IS NOT NULL AND "signedAt" IS NOT NULL)));
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_shape" CHECK ("sourceCode" IN ('BANK','PAYROLL','INVENTORY') AND "importStatus" IN ('PENDING_REVIEW','APPROVED','REJECTED','SUPERSEDED') AND "pendingCount" >= 0 AND "revision" >= 1);
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_decided" CHECK (("importStatus" = 'PENDING_REVIEW') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpCloseImport" ADD CONSTRAINT "ErpCloseImport_two_people" CHECK (("importStatus" NOT IN ('APPROVED','SUPERSEDED') OR "decidedByUserId" IS NOT NULL) AND "approvedAlone" = COALESCE("importStatus" IN ('APPROVED','SUPERSEDED') AND "decidedByUserId" = "preparedByUserId", false));
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_shape" CHECK ("adjustmentKind" IN ('ACCRUAL','PREPAYMENT','FX_REMEASUREMENT','CLOSING_TRANSFER','CORPORATE_TAX','OTHER') AND "adjustmentStatus" IN ('PROPOSED','POSTED','REJECTED','WITHDRAWN') AND "adjustmentNo" >= 1);
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_decided" CHECK (("adjustmentStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_posted" CHECK ("adjustmentStatus" <> 'POSTED' OR ("decidedByUserId" IS NOT NULL AND ("journalId" IS NOT NULL OR ("adjustmentKind" = 'FX_REMEASUREMENT' AND "reversesOn" IS NULL AND COALESCE(jsonb_array_length("contentJson"->'lines'), 1) = 0))));
ALTER TABLE "ErpCloseAdjustment" ADD CONSTRAINT "ErpCloseAdjustment_two_people" CHECK ("approvedAlone" = COALESCE("adjustmentStatus" = 'POSTED' AND "decidedByUserId" = "proposedByUserId", false));
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_shape" CHECK ("reopeningStatus" IN ('REQUESTED','APPROVED','REJECTED','WITHDRAWN') AND "periodVersion" >= 1);
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_decided" CHECK (("reopeningStatus" = 'REQUESTED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpPeriodReopening" ADD CONSTRAINT "ErpPeriodReopening_two_people" CHECK (("reopeningStatus" <> 'APPROVED' OR ("decidedByUserId" IS NOT NULL AND "effectsJson" IS NOT NULL)) AND "approvedAlone" = COALESCE("reopeningStatus" = 'APPROVED' AND "decidedByUserId" = "requestedByUserId", false));

-- A record one person both prepared and approved needs the book's owner to
-- have allowed it (see the fixed-asset migration).
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCloseRun" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCloseImport" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCloseAdjustment" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpPeriodReopening" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();

-- ─── Guards ────────────────────────────────────────────────────────────────
-- A run starts OPEN on an open month, one revision after the last. It freezes,
-- freezes again, locks on what was last frozen, and is reopened only by an
-- approved request. What it stands on never changes.
CREATE OR REPLACE FUNCTION erp_close_run_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['closeStatus','snapshotNo','frozenHash','frozenAt','frozenByUserId','lockedByUserId','approvedAlone','lockedAt','lockedPeriodVersion','closedCode','closedByUserId','closedAt','version'];
    period "ErpFiscalPeriod";
    last_revision integer;
BEGIN
    SELECT * INTO period FROM "ErpFiscalPeriod" WHERE "id" = NEW."periodId" AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "periodCode" = NEW."periodCode";
    IF period."id" IS NULL THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_PERIOD: a close is of a month of its own book';
    END IF;
    IF TG_OP = 'INSERT' THEN
        SELECT COALESCE(MAX("revision"), 0) INTO last_revision FROM "ErpCloseRun" WHERE "tenantId" = NEW."tenantId" AND "periodId" = NEW."periodId";
        IF NEW."closeStatus" <> 'OPEN' OR NEW."version" <> 1 OR NEW."snapshotNo" IS NOT NULL OR NEW."lockedByUserId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_START: a close starts open with nothing frozen';
        END IF;
        IF period."status" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_PERIOD: a close starts on an open month';
        END IF;
        IF NEW."revision" <> last_revision + 1 THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_REVISION: a close is the next revision of its month';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_FIXED: what a close stands on never changes';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_VERSION: a close moves one version at a time';
    END IF;
    IF NOT ((OLD."closeStatus" IN ('OPEN','PROVISIONAL') AND NEW."closeStatus" = 'PROVISIONAL')
         OR (OLD."closeStatus" = 'PROVISIONAL' AND NEW."closeStatus" = 'LOCKED')
         OR (OLD."closeStatus" = 'LOCKED' AND NEW."closeStatus" = 'REOPENED')) THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_STEP: a close does not go from % to %', OLD."closeStatus", NEW."closeStatus";
    END IF;
    IF NEW."closeStatus" = 'PROVISIONAL' THEN
        IF NEW."snapshotNo" IS NOT DISTINCT FROM OLD."snapshotNo" OR NOT EXISTS (
            SELECT 1 FROM "ErpCloseSnapshot" s WHERE s."closeRunId" = NEW."id" AND s."snapshotNo" = NEW."snapshotNo"
               AND s."frozenHash" = NEW."frozenHash" AND s."frozenByUserId" = NEW."frozenByUserId") THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_SNAPSHOT: a provisional close names the snapshot it was frozen as';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."snapshotNo", NEW."frozenHash", NEW."frozenAt", NEW."frozenByUserId") IS DISTINCT FROM (OLD."snapshotNo", OLD."frozenHash", OLD."frozenAt", OLD."frozenByUserId") THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_SNAPSHOT: only a freeze changes what a close is frozen as';
    END IF;
    IF NEW."closeStatus" = 'LOCKED' THEN
        IF EXISTS (SELECT 1 FROM "ErpCloseItem" i WHERE i."closeRunId" = NEW."id" AND i."itemStatus" NOT IN ('SIGNED','NOT_APPLICABLE'))
           OR NOT EXISTS (SELECT 1 FROM "ErpCloseItem" i WHERE i."closeRunId" = NEW."id" AND i."itemStatus" = 'SIGNED') THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_UNSIGNED: every line of a close is signed before it locks';
        END IF;
        IF period."status" <> 'OPEN' OR NEW."lockedPeriodVersion" <> period."version" + 1 THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_PERIOD: a close locks the month as it stands open';
        END IF;
    ELSIF NEW."closeStatus" = 'REOPENED' THEN
        IF (NEW."lockedByUserId", NEW."lockedAt", NEW."lockedPeriodVersion") IS DISTINCT FROM (OLD."lockedByUserId", OLD."lockedAt", OLD."lockedPeriodVersion") THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_FIXED: a reopened close keeps who locked it and when';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpPeriodReopening" r WHERE r."tenantId" = NEW."tenantId" AND r."periodId" = NEW."periodId"
                          AND r."reopeningStatus" = 'APPROVED' AND r."periodVersion" = OLD."lockedPeriodVersion") THEN
            RAISE EXCEPTION 'ERP_CLOSE_RUN_REOPENING: a locked close is reopened by an approved request';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_run_guard ON "ErpCloseRun";
CREATE TRIGGER erp_close_run_guard BEFORE INSERT OR UPDATE ON "ErpCloseRun"
    FOR EACH ROW EXECUTE FUNCTION erp_close_run_guard();

-- A locked run and its closed month are one act: at commit both hold.
CREATE OR REPLACE FUNCTION erp_close_run_locks_period() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."closeStatus" = 'LOCKED'
       AND EXISTS (SELECT 1 FROM "ErpCloseRun" r WHERE r."id" = NEW."id" AND r."closeStatus" = 'LOCKED')
       AND NOT EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p WHERE p."id" = NEW."periodId" AND p."status" = 'CLOSED' AND p."version" = NEW."lockedPeriodVersion") THEN
        RAISE EXCEPTION 'ERP_CLOSE_RUN_PERIOD: a locked close has its month closed';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_run_locks_period ON "ErpCloseRun";
CREATE CONSTRAINT TRIGGER erp_close_run_locks_period AFTER UPDATE ON "ErpCloseRun"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_close_run_locks_period();

-- A snapshot is written once, in order, while its run takes work.
CREATE OR REPLACE FUNCTION erp_close_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_no integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_CLOSE_SNAPSHOT_FIXED: a snapshot is written once';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpCloseRun" r WHERE r."id" = NEW."closeRunId" AND r."tenantId" = NEW."tenantId" AND r."closeStatus" IN ('OPEN','PROVISIONAL')) THEN
        RAISE EXCEPTION 'ERP_CLOSE_SNAPSHOT_RUN: only a close under way is frozen';
    END IF;
    SELECT COALESCE(MAX("snapshotNo"), 0) INTO last_no FROM "ErpCloseSnapshot" WHERE "closeRunId" = NEW."closeRunId";
    IF NEW."snapshotNo" <> last_no + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_SNAPSHOT_ORDER: snapshots are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_snapshot_guard ON "ErpCloseSnapshot";
CREATE TRIGGER erp_close_snapshot_guard BEFORE INSERT OR UPDATE ON "ErpCloseSnapshot"
    FOR EACH ROW EXECUTE FUNCTION erp_close_snapshot_guard();

-- A line of the checklist changes only while its run takes work, and only its
-- status and signature.
CREATE OR REPLACE FUNCTION erp_close_item_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['itemStatus','signedWatermark','signedReadingJson','signedByUserId','signedAt','version'];
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpCloseRun" r WHERE r."id" = NEW."closeRunId" AND r."tenantId" = NEW."tenantId" AND r."closeStatus" IN ('OPEN','PROVISIONAL')) THEN
        RAISE EXCEPTION 'ERP_CLOSE_ITEM_RUN: a finished close is never signed again';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."itemStatus" NOT IN ('OPEN','NOT_APPLICABLE') OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_CLOSE_ITEM_START: a line starts unsigned';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_CLOSE_ITEM_FIXED: a line keeps its place and kind';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_ITEM_VERSION: a line moves one version at a time';
    END IF;
    IF NEW."itemStatus" <> 'SIGNED' AND (NEW."signedWatermark", NEW."signedByUserId", NEW."signedAt") IS DISTINCT FROM (OLD."signedWatermark", OLD."signedByUserId", OLD."signedAt") THEN
        RAISE EXCEPTION 'ERP_CLOSE_ITEM_SIGNATURE: only signing changes a signature';
    END IF;
    IF NEW."itemStatus" = 'SIGNED' AND NEW."signedAt" IS NOT DISTINCT FROM OLD."signedAt" THEN
        RAISE EXCEPTION 'ERP_CLOSE_ITEM_SIGNATURE: a line is signed by a new signature';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_item_guard ON "ErpCloseItem";
CREATE TRIGGER erp_close_item_guard BEFORE INSERT OR UPDATE ON "ErpCloseItem"
    FOR EACH ROW EXECUTE FUNCTION erp_close_item_guard();

-- Outside balances are stated once per revision for an open month, decided
-- once, and set aside only by a newer approved revision.
CREATE OR REPLACE FUNCTION erp_close_import_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['importStatus','decidedByUserId','approvedAlone','decidedAt','closedCode','version'];
    last_revision integer;
    month_open boolean;
BEGIN
    month_open := EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p WHERE p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."periodCode" = NEW."periodCode" AND p."status" = 'OPEN');
    IF TG_OP = 'INSERT' THEN
        SELECT COALESCE(MAX("revision"), 0) INTO last_revision FROM "ErpCloseImport"
         WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "periodCode" = NEW."periodCode" AND "sourceCode" = NEW."sourceCode";
        IF NEW."importStatus" <> 'PENDING_REVIEW' OR NEW."version" <> 1 OR NEW."revision" <> last_revision + 1 THEN
            RAISE EXCEPTION 'ERP_CLOSE_IMPORT_START: an import is the next revision and waits for review';
        END IF;
        IF NOT month_open THEN
            RAISE EXCEPTION 'ERP_CLOSE_IMPORT_PERIOD: outside balances are stated for an open month';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_CLOSE_IMPORT_FIXED: an import is never rewritten; send a new revision';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_IMPORT_VERSION: an import moves one version at a time';
    END IF;
    IF NOT ((OLD."importStatus" = 'PENDING_REVIEW' AND NEW."importStatus" IN ('APPROVED','REJECTED'))
         OR (OLD."importStatus" = 'APPROVED' AND NEW."importStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_CLOSE_IMPORT_STEP: an import is decided once';
    END IF;
    IF NEW."importStatus" = 'APPROVED' AND NOT month_open THEN
        RAISE EXCEPTION 'ERP_CLOSE_IMPORT_PERIOD: outside balances are approved for an open month';
    END IF;
    IF NEW."importStatus" = 'SUPERSEDED' AND (NEW."decidedByUserId", NEW."decidedAt") IS DISTINCT FROM (OLD."decidedByUserId", OLD."decidedAt") THEN
        RAISE EXCEPTION 'ERP_CLOSE_IMPORT_FIXED: a superseded import keeps who approved it';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_import_guard ON "ErpCloseImport";
CREATE TRIGGER erp_close_import_guard BEFORE INSERT OR UPDATE ON "ErpCloseImport"
    FOR EACH ROW EXECUTE FUNCTION erp_close_import_guard();

-- A closing entry is proposed while its run takes work and decided once. It
-- is posted only with a posted journal of its book, and names its reversal
-- once.
CREATE OR REPLACE FUNCTION erp_close_adjustment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['adjustmentStatus','journalId','reversalJournalId','decidedByUserId','approvedAlone','decidedAt','closedCode','version'];
    last_no integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT COALESCE(MAX("adjustmentNo"), 0) INTO last_no FROM "ErpCloseAdjustment"
         WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "periodCode" = NEW."periodCode";
        IF NEW."adjustmentStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."adjustmentNo" <> last_no + 1 OR NEW."journalId" IS NOT NULL OR NEW."reversalJournalId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_START: an entry is proposed first, numbered within its month';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpCloseRun" r WHERE r."id" = NEW."closeRunId" AND r."tenantId" = NEW."tenantId" AND r."bookId" = NEW."bookId"
                          AND r."periodCode" = NEW."periodCode" AND r."closeStatus" IN ('OPEN','PROVISIONAL')) THEN
            RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_RUN: an entry belongs to a close under way';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_FIXED: a proposed entry is never rewritten';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_VERSION: an entry moves one version at a time';
    END IF;
    IF OLD."adjustmentStatus" = 'POSTED' AND NEW."adjustmentStatus" = 'POSTED' THEN
        IF OLD."reversalJournalId" IS NOT NULL OR NEW."reversalJournalId" IS NULL OR OLD."reversesOn" IS NULL
           OR (to_jsonb(NEW) - ARRAY['reversalJournalId','version']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reversalJournalId','version']) THEN
            RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_FIXED: a posted entry only names its reversal, once';
        END IF;
    ELSIF OLD."adjustmentStatus" <> 'PROPOSED' OR NEW."adjustmentStatus" NOT IN ('POSTED','REJECTED','WITHDRAWN') OR NEW."reversalJournalId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_STEP: an entry is decided once';
    END IF;
    IF NEW."adjustmentStatus" <> 'POSTED' AND NEW."journalId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_JOURNAL: an entry that was not posted has no journal';
    END IF;
    IF NEW."journalId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j WHERE j."id" = NEW."journalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED') THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_JOURNAL: an entry names a posted journal of its book';
    END IF;
    IF NEW."reversalJournalId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j WHERE j."id" = NEW."reversalJournalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED'
           AND (j."entryDate" = NEW."reversesOn" OR j."reversesJournalId" = NEW."journalId")) THEN
        RAISE EXCEPTION 'ERP_CLOSE_ADJUSTMENT_JOURNAL: an entry is taken back by a posted journal of the day it was due, or by a reversal of its own journal';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_close_adjustment_guard ON "ErpCloseAdjustment";
CREATE TRIGGER erp_close_adjustment_guard BEFORE INSERT OR UPDATE ON "ErpCloseAdjustment"
    FOR EACH ROW EXECUTE FUNCTION erp_close_adjustment_guard();

-- A reopening is asked for a closed month at the version it was closed at,
-- and decided once.
CREATE OR REPLACE FUNCTION erp_period_reopening_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['reopeningStatus','effectsJson','decidedByUserId','approvedAlone','decidedAt','closedCode','version'];
    still_closed boolean;
BEGIN
    still_closed := EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p WHERE p."id" = NEW."periodId" AND p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId"
                               AND p."periodCode" = NEW."periodCode" AND p."status" = 'CLOSED' AND p."version" = NEW."periodVersion");
    IF TG_OP = 'INSERT' THEN
        IF NEW."reopeningStatus" <> 'REQUESTED' OR NEW."version" <> 1 OR NOT still_closed THEN
            RAISE EXCEPTION 'ERP_PERIOD_REOPENING_START: a reopening is asked for a month as it was closed';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_PERIOD_REOPENING_FIXED: a request to reopen is never rewritten';
    END IF;
    IF OLD."reopeningStatus" <> 'REQUESTED' OR NEW."reopeningStatus" NOT IN ('APPROVED','REJECTED','WITHDRAWN') OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PERIOD_REOPENING_STEP: a request to reopen is decided once';
    END IF;
    IF NEW."reopeningStatus" = 'APPROVED' AND NOT still_closed THEN
        RAISE EXCEPTION 'ERP_PERIOD_REOPENING_STEP: the month moved since the request';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_period_reopening_guard ON "ErpPeriodReopening";
CREATE TRIGGER erp_period_reopening_guard BEFORE INSERT OR UPDATE ON "ErpPeriodReopening"
    FOR EACH ROW EXECUTE FUNCTION erp_period_reopening_guard();

-- Whether a month can close only through a close run: it holds a posting or a
-- draft, it ends a year that holds a posting, a document or a source of the
-- month still waits, a closing entry still has to be reversed in it, the
-- asset register still owes it a decision or a charge, an outside balance was
-- stated for it, or a close was started for it. What the application reads
-- beyond this (a VAT return, a balance nobody confirmed) it asks first.
CREATE OR REPLACE FUNCTION erp_period_needs_close_run(period "ErpFiscalPeriod") RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ErpJournal" j
         WHERE j."tenantId" = period."tenantId" AND j."bookId" = period."bookId" AND j."status" = 'POSTED' AND j."entryDate" <= period."endsOn"
           AND j."entryDate" >= CASE WHEN period."periodCode" LIKE '%-12' THEN date_trunc('year', period."startsOn"::timestamp)::date ELSE period."startsOn" END)
        OR EXISTS (
        SELECT 1 FROM "ErpJournal" j
         WHERE j."tenantId" = period."tenantId" AND j."bookId" = period."bookId" AND j."status" = 'DRAFT' AND j."periodId" = period."id")
        OR EXISTS (
        SELECT 1 FROM "ErpSupplierBill" b
         WHERE b."tenantId" = period."tenantId" AND b."bookId" = period."bookId" AND b."status" IN ('CAPTURED','APPROVED') AND b."journalId" IS NULL
           AND b."documentDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpSalesDocument" d
         WHERE d."tenantId" = period."tenantId" AND d."bookId" = period."bookId" AND d."status" IN ('ISSUED','HELD') AND d."journalId" IS NULL
           AND d."taxPointDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpRoutedSource" s
         WHERE s."tenantId" = period."tenantId" AND s."bookId" = period."bookId" AND s."status" = 'HELD_FOR_REVIEW'
           AND s."documentDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpCloseAdjustment" a
         WHERE a."tenantId" = period."tenantId" AND a."bookId" = period."bookId" AND a."adjustmentStatus" = 'POSTED' AND a."reversalJournalId" IS NULL
           AND a."reversesOn" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "FixedAsset" f
         WHERE f."tenantId" = period."tenantId" AND f."bookId" = period."bookId" AND f."assetStatus" = 'PENDING_APPROVAL' AND f."acquiredOn" <= period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e
         WHERE e."tenantId" = period."tenantId" AND e."bookId" = period."bookId" AND e."eventStatus" = 'PROPOSED' AND e."effectiveOn" <= period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpDepreciationRun" d
         WHERE d."tenantId" = period."tenantId" AND d."bookId" = period."bookId" AND d."runStatus" = 'PREPARED' AND d."periodCode" <= period."periodCode")
        OR EXISTS (
        -- A component whose latest schedule still has something to write off and that no posted charge of this month or later caught up with.
        SELECT 1 FROM "FixedAsset" f JOIN "FixedAssetSchedule" s ON s."tenantId" = f."tenantId" AND s."assetId" = f."id"
         WHERE f."tenantId" = period."tenantId" AND f."bookId" = period."bookId" AND f."assetStatus" = 'ACTIVE' AND s."firstPeriod" <= period."periodCode"
           AND NOT EXISTS (SELECT 1 FROM "FixedAssetSchedule" n WHERE n."tenantId" = s."tenantId" AND n."componentId" = s."componentId"
                              AND n."schedulePurpose" = s."schedulePurpose" AND n."revision" > s."revision" AND n."firstPeriod" <= period."periodCode")
           AND NOT EXISTS (SELECT 1 FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" d ON d."tenantId" = l."tenantId" AND d."id" = l."runId"
                            WHERE l."tenantId" = s."tenantId" AND l."componentId" = s."componentId" AND l."schedulePurpose" = s."schedulePurpose"
                              AND l."periodCode" >= period."periodCode" AND d."runStatus" = 'POSTED')
           AND s."depreciableMinor" + s."priorDepreciatedMinor" > COALESCE((
                SELECT o."priorDepreciatedMinor" FROM "FixedAssetSchedule" o WHERE o."tenantId" = s."tenantId" AND o."componentId" = s."componentId"
                   AND o."schedulePurpose" = s."schedulePurpose" AND o."revision" = 1), 0) + COALESCE((
                SELECT SUM(l."amountMinor") FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" d ON d."tenantId" = l."tenantId" AND d."id" = l."runId"
                 WHERE l."tenantId" = s."tenantId" AND l."componentId" = s."componentId" AND l."schedulePurpose" = s."schedulePurpose" AND d."runStatus" = 'POSTED'), 0))
        OR EXISTS (
        SELECT 1 FROM "ErpCloseImport" i
         WHERE i."tenantId" = period."tenantId" AND i."bookId" = period."bookId" AND i."periodCode" = period."periodCode" AND i."importStatus" IN ('PENDING_REVIEW','APPROVED'))
        OR EXISTS (
        SELECT 1 FROM "ErpCloseRun" r
         WHERE r."tenantId" = period."tenantId" AND r."bookId" = period."bookId" AND r."periodId" = period."id" AND r."closeStatus" IN ('OPEN','PROVISIONAL'))
$$;

-- A month moves from OPEN to CLOSED and back, one version at a time. One that
-- needs a close run closes only with the run that locked it; a closed month
-- opens again only with an approved request, and only while no later month is
-- closed.
CREATE OR REPLACE FUNCTION erp_fiscal_period_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'status' - 'version' - 'closedAt' - 'closedByUserId')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'version' - 'closedAt' - 'closedByUserId') THEN
        RAISE EXCEPTION 'ERP_PERIOD_FIXED: a period''s month and currency never change';
    END IF;
    IF NEW."status" = OLD."status" OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PERIOD_FIXED: a period closes or opens again, one version at a time';
    END IF;
    IF NEW."status" = 'CLOSED' THEN
        IF erp_period_needs_close_run(OLD) AND NOT EXISTS (
            SELECT 1 FROM "ErpCloseRun" r WHERE r."tenantId" = NEW."tenantId" AND r."periodId" = NEW."id"
               AND r."closeStatus" = 'LOCKED' AND r."lockedPeriodVersion" = NEW."version") THEN
            RAISE EXCEPTION 'ERP_PERIOD_NEEDS_CLOSE_RUN: a month with postings closes through its close';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpPeriodReopening" r WHERE r."tenantId" = NEW."tenantId" AND r."periodId" = NEW."id"
                      AND r."reopeningStatus" = 'APPROVED' AND r."periodVersion" = OLD."version") THEN
        RAISE EXCEPTION 'ERP_PERIOD_NEEDS_REOPENING: a closed month opens again only when a second person approved it';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p WHERE p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."status" = 'CLOSED' AND p."startsOn" > NEW."startsOn") THEN
        RAISE EXCEPTION 'ERP_PERIOD_LATER_CLOSED: open the later month first';
    END IF;
    RETURN NEW;
END;
$$;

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
