-- Inflect Business P17: VAT decisions, period packages and their history.
--
-- Additive: nine new tables, and one replaced trigger function (the filing
-- register's guard, which now needs an accepted package before a VAT return
-- or a VIES statement is marked filed). No existing row is read or written.
-- ROLLBACK: forward-fix only. Before use, drop the nine tables and restore
-- erp_filing_obligation_guard() from 20261221234000_erp_filing_register.

CREATE TABLE "ErpTaxRulesetReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "reviewOutcome" TEXT NOT NULL,
    "opinionRef" TEXT NOT NULL,
    "reviewedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxRulesetReview_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxApproverSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "secondApprover" BOOLEAN NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxApproverSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxCoefficient" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "coefficientBp" INTEGER NOT NULL,
    "calculationRef" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxCoefficient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "register" TEXT NOT NULL,
    "documentCode" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "documentDay" DATE NOT NULL,
    "taxPointDay" DATE NOT NULL,
    "originPeriodCode" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "counterpartyJson" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "linesJson" JSONB NOT NULL,
    "evidenceCode" TEXT,
    "supportRef" TEXT,
    "originalEntryId" TEXT,
    "supersedesEntryId" TEXT,
    "rulesetVersion" TEXT NOT NULL,
    "entryStatus" TEXT NOT NULL,
    "holdCode" TEXT,
    "blockCode" TEXT,
    "exclusionCode" TEXT,
    "correctionBasis" TEXT,
    "decidedByUserId" TEXT,
    "decidedAlone" BOOLEAN NOT NULL DEFAULT false,
    "decidedAt" TIMESTAMP(3),
    "contentHash" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxFilerProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "taxFilerJson" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxFilerProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxPackage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "taxService" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "packageStatus" TEXT NOT NULL,
    "rulesetVersion" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "manifestHash" TEXT NOT NULL,
    "manifestJson" JSONB NOT NULL,
    "boxesJson" JSONB NOT NULL,
    "bridgeJson" JSONB NOT NULL,
    "findingsJson" JSONB NOT NULL,
    "blockerCount" INTEGER NOT NULL,
    "warningCount" INTEGER NOT NULL,
    "filerRevision" INTEGER NOT NULL,
    "settlementJson" JSONB NOT NULL,
    "entryIds" TEXT[],
    "sourceCutoffAt" TIMESTAMP(3) NOT NULL,
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "packetHash" TEXT,
    "amendsPackageId" TEXT,
    "amendmentBasis" TEXT,
    "incomingNumber" TEXT,
    "receivedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxPackage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxPackageFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "fileKind" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "recordCount" INTEGER NOT NULL,
    "taxFileBase64" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxPackageFile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxPackageEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "eventKind" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "acquisition" TEXT NOT NULL,
    "incomingNumber" TEXT,
    "noticeSha256" TEXT,
    "rejectionCodes" TEXT[],
    "correctionDueDay" DATE,
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxPackageEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTaxBridgeSignoff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "groupCode" TEXT NOT NULL,
    "differenceMinor" INTEGER NOT NULL,
    "signoffCode" TEXT NOT NULL,
    "signoffNote" TEXT,
    "signedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxBridgeSignoff_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpTaxRulesetReview_tenantId_bookId_rulesetVersion_createdA_idx" ON "ErpTaxRulesetReview"("tenantId", "bookId", "rulesetVersion", "createdAt");

CREATE UNIQUE INDEX "ErpTaxApproverSetting_tenantId_bookId_revision_key" ON "ErpTaxApproverSetting"("tenantId", "bookId", "revision");
CREATE UNIQUE INDEX "ErpTaxCoefficient_tenantId_bookId_taxYear_revision_key" ON "ErpTaxCoefficient"("tenantId", "bookId", "taxYear", "revision");

CREATE INDEX "ErpTaxEntry_tenantId_bookId_periodCode_entryStatus_idx" ON "ErpTaxEntry"("tenantId", "bookId", "periodCode", "entryStatus");

CREATE INDEX "ErpTaxEntry_tenantId_bookId_originPeriodCode_entryStatus_idx" ON "ErpTaxEntry"("tenantId", "bookId", "originPeriodCode", "entryStatus");

CREATE INDEX "ErpTaxEntry_tenantId_sourceKind_sourceId_idx" ON "ErpTaxEntry"("tenantId", "sourceKind", "sourceId");

CREATE UNIQUE INDEX "ErpTaxEntry_tenantId_commandId_key" ON "ErpTaxEntry"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpTaxFilerProfile_tenantId_bookId_revision_key" ON "ErpTaxFilerProfile"("tenantId", "bookId", "revision");

CREATE INDEX "ErpTaxPackage_tenantId_bookId_packageStatus_idx" ON "ErpTaxPackage"("tenantId", "bookId", "packageStatus");

CREATE UNIQUE INDEX "ErpTaxPackage_tenantId_commandId_key" ON "ErpTaxPackage"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpTaxPackage_tenantId_bookId_taxService_periodCode_revisio_key" ON "ErpTaxPackage"("tenantId", "bookId", "taxService", "periodCode", "revision");

CREATE INDEX "ErpTaxPackageFile_tenantId_packageId_idx" ON "ErpTaxPackageFile"("tenantId", "packageId");

CREATE UNIQUE INDEX "ErpTaxPackageFile_packageId_fileKind_key" ON "ErpTaxPackageFile"("packageId", "fileKind");

CREATE INDEX "ErpTaxPackageEvent_tenantId_packageId_createdAt_idx" ON "ErpTaxPackageEvent"("tenantId", "packageId", "createdAt");

CREATE UNIQUE INDEX "ErpTaxPackageEvent_tenantId_commandId_key" ON "ErpTaxPackageEvent"("tenantId", "commandId");

CREATE INDEX "ErpTaxBridgeSignoff_tenantId_packageId_idx" ON "ErpTaxBridgeSignoff"("tenantId", "packageId");

CREATE UNIQUE INDEX "ErpTaxBridgeSignoff_packageId_groupCode_key" ON "ErpTaxBridgeSignoff"("packageId", "groupCode");

ALTER TABLE "ErpTaxRulesetReview" ADD CONSTRAINT "ErpTaxRulesetReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxApproverSetting" ADD CONSTRAINT "ErpTaxApproverSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTaxCoefficient" ADD CONSTRAINT "ErpTaxCoefficient_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxEntry" ADD CONSTRAINT "ErpTaxEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxFilerProfile" ADD CONSTRAINT "ErpTaxFilerProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxPackage" ADD CONSTRAINT "ErpTaxPackage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxPackageFile" ADD CONSTRAINT "ErpTaxPackageFile_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "ErpTaxPackage"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpTaxPackageFile" ADD CONSTRAINT "ErpTaxPackageFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxPackageEvent" ADD CONSTRAINT "ErpTaxPackageEvent_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "ErpTaxPackage"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpTaxPackageEvent" ADD CONSTRAINT "ErpTaxPackageEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpTaxBridgeSignoff" ADD CONSTRAINT "ErpTaxBridgeSignoff_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "ErpTaxPackage"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpTaxBridgeSignoff" ADD CONSTRAINT "ErpTaxBridgeSignoff_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── One live decision per document, one open package per period ───────────
CREATE UNIQUE INDEX "ErpTaxEntry_live_source_key" ON "ErpTaxEntry"("tenantId", "bookId", "sourceKind", "sourceId")
    WHERE "entryStatus" IN ('INCLUDED', 'BLOCKED', 'EXCLUDED');
CREATE UNIQUE INDEX "ErpTaxEntry_held_source_key" ON "ErpTaxEntry"("tenantId", "bookId", "sourceKind", "sourceId")
    WHERE "entryStatus" = 'HELD';
CREATE UNIQUE INDEX "ErpTaxPackage_open_period_key" ON "ErpTaxPackage"("tenantId", "bookId", "taxService", "periodCode")
    WHERE "packageStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED');
CREATE UNIQUE INDEX "ErpTaxPackage_incoming_number_key" ON "ErpTaxPackage"("tenantId", "bookId", "taxService", "incomingNumber")
    WHERE "incomingNumber" IS NOT NULL;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpTaxRulesetReview" ADD CONSTRAINT "ErpTaxRulesetReview_shape"
    CHECK ("reviewOutcome" IN ('APPROVED', 'REFUSED') AND "rulesetHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpTaxApproverSetting" ADD CONSTRAINT "ErpTaxApproverSetting_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpTaxCoefficient" ADD CONSTRAINT "ErpTaxCoefficient_shape"
    CHECK ("taxYear" BETWEEN 2025 AND 2100 AND "revision" >= 1 AND "coefficientBp" BETWEEN 0 AND 10000 AND "coefficientBp" % 100 = 0);
ALTER TABLE "ErpTaxFilerProfile" ADD CONSTRAINT "ErpTaxFilerProfile_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpTaxEntry" ADD CONSTRAINT "ErpTaxEntry_shape" CHECK (
    "sourceKind" IN ('SALES_DOCUMENT', 'SUPPLIER_BILL', 'MANUAL')
    AND "register" IN ('SALES', 'PURCHASES')
    AND "currency" IN ('EUR', 'BGN')
    AND "originPeriodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND "periodCode" >= "originPeriodCode"
    AND "sourceHash" ~ '^[0-9a-f]{64}$' AND "contentHash" ~ '^[0-9a-f]{64}$'
    AND "version" >= 1
    AND "entryStatus" IN ('INCLUDED', 'HELD', 'BLOCKED', 'EXCLUDED', 'SUPERSEDED')
    AND ("holdCode" IS NULL OR "holdCode" IN ('EXCLUSION_REVIEW', 'PERIOD_FILED'))
    AND ("entryStatus" <> 'HELD' OR "holdCode" IS NOT NULL)
    AND ("entryStatus" <> 'BLOCKED' OR "blockCode" IS NOT NULL)
    AND ("entryStatus" <> 'INCLUDED' OR ("blockCode" IS NULL AND "exclusionCode" IS NULL))
    AND ("entryStatus" <> 'EXCLUDED' OR ("exclusionCode" IS NOT NULL AND "decidedByUserId" IS NOT NULL))
    AND ("correctionBasis" IS NULL OR ("correctionBasis" IN ('DISCOVERY_PERIOD', 'REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE') AND "decidedByUserId" IS NOT NULL))
    AND (("decidedByUserId" IS NULL) = ("decidedAt" IS NULL))
    AND ("decidedAlone" = ("decidedByUserId" IS NOT NULL AND "decidedByUserId" = "createdByUserId"))
);
ALTER TABLE "ErpTaxPackage" ADD CONSTRAINT "ErpTaxPackage_shape" CHECK (
    "taxService" IN ('VAT_RETURN', 'VIES_RETURN')
    AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND "currency" IN ('EUR', 'BGN')
    AND "revision" >= 1 AND "version" >= 1 AND "blockerCount" >= 0 AND "warningCount" >= 0
    AND "packageStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'INVALIDATED')
    AND "rulesetHash" ~ '^[0-9a-f]{64}$' AND "inputHash" ~ '^[0-9a-f]{64}$' AND "manifestHash" ~ '^[0-9a-f]{64}$'
    AND ("packageStatus" NOT IN ('PENDING_APPROVAL', 'APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED')
         OR ("submittedByUserId" IS NOT NULL AND "submittedAt" IS NOT NULL AND "blockerCount" = 0))
    AND ("packageStatus" NOT IN ('APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED')
         OR ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL AND "packetHash" IS NOT NULL AND "packetHash" ~ '^[0-9a-f]{64}$'))
    AND ("approvedAlone" OR "approvedByUserId" IS NULL OR ("approvedByUserId" <> "preparedByUserId" AND "approvedByUserId" <> "submittedByUserId"))
    AND (NOT "approvedAlone" OR "approvedByUserId" IS NOT NULL)
    AND ("packageStatus" NOT IN ('RECEIVED', 'ACCEPTED') OR ("incomingNumber" IS NOT NULL AND "receivedAt" IS NOT NULL))
    AND (("packageStatus" IN ('WITHDRAWN', 'INVALIDATED')) = ("closedCode" IS NOT NULL AND "closedAt" IS NOT NULL))
    AND (("amendsPackageId" IS NULL) = ("amendmentBasis" IS NULL))
    AND ("amendmentBasis" IS NULL OR "amendmentBasis" IN ('REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE', 'REJECTED_BY_AUTHORITY'))
);
ALTER TABLE "ErpTaxPackageFile" ADD CONSTRAINT "ErpTaxPackageFile_shape"
    CHECK ("fileKind" IN ('DEKLAR', 'PRODAGBI', 'POKUPKI', 'VIES') AND "fileSha256" ~ '^[0-9a-f]{64}$' AND "byteLength" >= 0 AND "recordCount" >= 0);
ALTER TABLE "ErpTaxPackageEvent" ADD CONSTRAINT "ErpTaxPackageEvent_shape" CHECK (
    "eventKind" IN ('RECEIPT', 'ACCEPTED', 'REJECTED')
    AND "acquisition" IN ('PORTAL', 'EMAIL_NOTICE', 'PAPER')
    AND ("eventKind" <> 'RECEIPT' OR "incomingNumber" IS NOT NULL)
    AND ("noticeSha256" IS NULL OR "noticeSha256" ~ '^[0-9a-f]{64}$')
    AND (("eventKind" = 'REJECTED') = (cardinality("rejectionCodes") > 0))
    AND ("correctionDueDay" IS NULL OR "eventKind" = 'REJECTED')
);
ALTER TABLE "ErpTaxBridgeSignoff" ADD CONSTRAINT "ErpTaxBridgeSignoff_shape" CHECK (
    "groupCode" IN ('TIMING', 'NON_DEDUCTIBLE', 'PARTIAL', 'PRIOR_CORRECTION', 'SELF_CHARGE', 'LEDGER_ONLY', 'UNEXPLAINED')
    AND ("groupCode" <> 'UNEXPLAINED' OR "signoffNote" IS NOT NULL)
);

-- ─── Written once ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_tax_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'ERP_TAX_WRITTEN_ONCE: % rows are written once', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_tax_written_once BEFORE UPDATE ON "ErpTaxRulesetReview" FOR EACH ROW EXECUTE FUNCTION erp_tax_written_once();
CREATE TRIGGER erp_tax_written_once BEFORE UPDATE ON "ErpTaxApproverSetting" FOR EACH ROW EXECUTE FUNCTION erp_tax_written_once();
CREATE TRIGGER erp_tax_written_once BEFORE UPDATE ON "ErpTaxCoefficient" FOR EACH ROW EXECUTE FUNCTION erp_tax_written_once();
CREATE TRIGGER erp_tax_written_once BEFORE UPDATE ON "ErpTaxPackageEvent" FOR EACH ROW EXECUTE FUNCTION erp_tax_written_once();

-- The three encrypted tables admit one change: a key rotation re-wrapping the
-- ciphertext, with every other column as it was.
CREATE OR REPLACE FUNCTION erp_tax_filer_profile_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF to_jsonb(NEW) - 'taxFilerJson' = to_jsonb(OLD) - 'taxFilerJson'
       AND (NEW."taxFilerJson" = OLD."taxFilerJson" OR (OLD."taxFilerJson" ~ '^v[12]:' AND (NEW."taxFilerJson" ~ '^v2:' OR (OLD."taxFilerJson" ~ '^v1:' AND NEW."taxFilerJson" ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_TAX_WRITTEN_ONCE: a filer revision is written once';
END;
$$;
CREATE TRIGGER erp_tax_filer_profile_guard BEFORE UPDATE ON "ErpTaxFilerProfile" FOR EACH ROW EXECUTE FUNCTION erp_tax_filer_profile_guard();

CREATE OR REPLACE FUNCTION erp_tax_signoff_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF to_jsonb(NEW) - 'signoffNote' = to_jsonb(OLD) - 'signoffNote'
       AND (NEW."signoffNote" IS NOT DISTINCT FROM OLD."signoffNote" OR (OLD."signoffNote" ~ '^v[12]:' AND (NEW."signoffNote" ~ '^v2:' OR (OLD."signoffNote" ~ '^v1:' AND NEW."signoffNote" ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_TAX_WRITTEN_ONCE: a sign-off is written once';
END;
$$;
CREATE TRIGGER erp_tax_signoff_guard BEFORE UPDATE ON "ErpTaxBridgeSignoff" FOR EACH ROW EXECUTE FUNCTION erp_tax_signoff_guard();

CREATE OR REPLACE FUNCTION erp_tax_package_file_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    p RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF to_jsonb(NEW) - 'taxFileBase64' = to_jsonb(OLD) - 'taxFileBase64'
           AND (NEW."taxFileBase64" = OLD."taxFileBase64" OR (OLD."taxFileBase64" ~ '^v[12]:' AND (NEW."taxFileBase64" ~ '^v2:' OR (OLD."taxFileBase64" ~ '^v1:' AND NEW."taxFileBase64" ~ '^v1:')))) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'ERP_TAX_WRITTEN_ONCE: a package file is written once';
    END IF;
    SELECT "tenantId", "taxService", "packageStatus" INTO p FROM "ErpTaxPackage" WHERE "id" = NEW."packageId";
    IF NOT FOUND OR p."tenantId" IS DISTINCT FROM NEW."tenantId" OR p."packageStatus" <> 'DRAFT'
       OR (p."taxService" = 'VIES_RETURN') IS DISTINCT FROM (NEW."fileKind" = 'VIES') THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: a file belongs to its own draft package';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_tax_package_file_guard BEFORE INSERT OR UPDATE ON "ErpTaxPackageFile" FOR EACH ROW EXECUTE FUNCTION erp_tax_package_file_guard();

-- ─── One person or two ─────────────────────────────────────────────────────
-- A book needs a second person until its owner says otherwise: the newest
-- setting decides, and no setting means two.
CREATE OR REPLACE FUNCTION erp_tax_one_person_allowed(tenant text, book text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT NOT a."secondApprover" FROM "ErpTaxApproverSetting" a
                      WHERE a."tenantId" = tenant AND a."bookId" = book ORDER BY a."revision" DESC LIMIT 1), false);
$$;

-- ─── Tax entries ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_tax_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['periodCode', 'entryStatus', 'correctionBasis', 'decidedByUserId', 'decidedAlone', 'decidedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."entryStatus" NOT IN ('INCLUDED', 'HELD', 'BLOCKED') OR NEW."decidedByUserId" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: an entry starts undecided';
        END IF;
        IF NEW."originalEntryId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpTaxEntry" o WHERE o."id" = NEW."originalEntryId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a correction names an entry of its own book';
        END IF;
        IF NEW."supersedesEntryId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpTaxEntry" o WHERE o."id" = NEW."supersedesEntryId" AND o."tenantId" = NEW."tenantId"
               AND o."sourceKind" = NEW."sourceKind" AND o."sourceId" = NEW."sourceId") THEN
            RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a decision replaces one about the same document';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a tax decision is replaced, never rewritten';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: versions move by one';
    END IF;
    IF NOT ((OLD."entryStatus" = 'HELD' AND NEW."entryStatus" IN ('INCLUDED', 'EXCLUDED', 'SUPERSEDED'))
         OR (OLD."entryStatus" IN ('INCLUDED', 'BLOCKED', 'EXCLUDED') AND NEW."entryStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: an entry moves only forward';
    END IF;
    IF OLD."entryStatus" = 'HELD' THEN
        IF NEW."decidedByUserId" IS NULL THEN
            RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a held entry needs a decision';
        END IF;
        IF NEW."decidedByUserId" = NEW."createdByUserId" AND NOT erp_tax_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_TAX_SELF_DECISION: a held entry needs a second person';
        END IF;
        IF OLD."holdCode" = 'PERIOD_FILED' AND NEW."entryStatus" <> 'SUPERSEDED' AND NEW."correctionBasis" IS NULL THEN
            RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a filed period needs a correction basis';
        END IF;
    ELSIF NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId" OR NEW."correctionBasis" IS DISTINCT FROM OLD."correctionBasis"
       OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" THEN
        RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: a decision is recorded once';
    END IF;
    IF NEW."periodCode" IS DISTINCT FROM OLD."periodCode"
       AND NOT (OLD."entryStatus" = 'HELD' AND NEW."entryStatus" = 'INCLUDED' AND NEW."correctionBasis" = 'DISCOVERY_PERIOD' AND NEW."periodCode" > OLD."periodCode") THEN
        RAISE EXCEPTION 'ERP_TAX_ENTRY_FIXED: only a late discovery moves the period';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_tax_entry_guard BEFORE INSERT OR UPDATE ON "ErpTaxEntry" FOR EACH ROW EXECUTE FUNCTION erp_tax_entry_guard();

-- ─── Sign-offs and authority events ────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_tax_package_child_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    p RECORD;
    kind text := to_jsonb(NEW) ->> 'eventKind';
BEGIN
    SELECT "tenantId", "packageStatus", "approvedAt" INTO p FROM "ErpTaxPackage" WHERE "id" = NEW."packageId";
    IF NOT FOUND OR p."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: the package is not this workspace''s';
    END IF;
    IF kind IS NULL AND p."packageStatus" <> 'DRAFT' THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: differences are signed on a draft';
    END IF;
    IF kind = 'RECEIPT' AND p."packageStatus" <> 'APPROVED'
       OR kind = 'ACCEPTED' AND p."packageStatus" <> 'RECEIVED'
       OR kind = 'REJECTED' AND p."packageStatus" NOT IN ('APPROVED', 'RECEIVED') THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: this answer does not fit where the package stands';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_tax_package_child_guard BEFORE INSERT ON "ErpTaxBridgeSignoff" FOR EACH ROW EXECUTE FUNCTION erp_tax_package_child_guard();
CREATE TRIGGER erp_tax_package_child_guard BEFORE INSERT ON "ErpTaxPackageEvent" FOR EACH ROW EXECUTE FUNCTION erp_tax_package_child_guard();

-- ─── Packages ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_tax_package_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['packageStatus', 'submittedByUserId', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'packetHash',
                           'incomingNumber', 'receivedAt', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
    outcome text;
    alone boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."packageStatus" <> 'DRAFT' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: a package starts as a draft';
        END IF;
        IF NEW."amendsPackageId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpTaxPackage" o WHERE o."id" = NEW."amendsPackageId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId"
               AND o."taxService" = NEW."taxService" AND o."periodCode" = NEW."periodCode" AND o."packageStatus" IN ('ACCEPTED', 'REJECTED')) THEN
            RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: an amendment names a decided package of its own period';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: what a package says is frozen';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: versions move by one';
    END IF;
    IF NOT ((OLD."packageStatus" = 'DRAFT' AND NEW."packageStatus" IN ('PENDING_APPROVAL', 'WITHDRAWN', 'INVALIDATED'))
         OR (OLD."packageStatus" = 'PENDING_APPROVAL' AND NEW."packageStatus" IN ('APPROVED', 'WITHDRAWN', 'INVALIDATED'))
         OR (OLD."packageStatus" = 'APPROVED' AND NEW."packageStatus" IN ('RECEIVED', 'REJECTED', 'WITHDRAWN'))
         OR (OLD."packageStatus" = 'RECEIVED' AND NEW."packageStatus" IN ('ACCEPTED', 'REJECTED'))) THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: a package moves only forward';
    END IF;
    IF OLD."submittedAt" IS NOT NULL AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt" OR NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAlone" IS DISTINCT FROM OLD."approvedAlone" OR NEW."packetHash" IS DISTINCT FROM OLD."packetHash")
       OR OLD."receivedAt" IS NOT NULL AND (NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt" OR NEW."incomingNumber" IS DISTINCT FROM OLD."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."packageStatus" = 'APPROVED' THEN
        alone := NEW."approvedByUserId" IN (NEW."preparedByUserId", NEW."submittedByUserId")
            OR EXISTS (SELECT 1 FROM "ErpTaxBridgeSignoff" s WHERE s."packageId" = NEW."id" AND s."signedByUserId" = NEW."approvedByUserId");
        SELECT r."reviewOutcome" INTO outcome FROM "ErpTaxRulesetReview" r
         WHERE r."tenantId" = NEW."tenantId" AND r."bookId" = NEW."bookId" AND r."rulesetVersion" = NEW."rulesetVersion" AND r."rulesetHash" = NEW."rulesetHash"
         ORDER BY r."createdAt" DESC, r."id" DESC LIMIT 1;
        IF outcome IS DISTINCT FROM 'APPROVED' THEN
            RAISE EXCEPTION 'ERP_TAX_RULESET_NOT_APPROVED: an accountant approves these VAT rules first';
        END IF;
        IF NEW."approvedAlone" IS DISTINCT FROM alone THEN
            RAISE EXCEPTION 'ERP_TAX_SELF_APPROVAL: a return says whether its approver also prepared or signed it';
        END IF;
        IF alone AND NOT erp_tax_one_person_allowed(NEW."tenantId", NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_TAX_SELF_APPROVAL: this book needs a second person';
        END IF;
    END IF;
    IF NEW."packageStatus" IN ('RECEIVED', 'ACCEPTED', 'REJECTED') AND NOT EXISTS (
        SELECT 1 FROM "ErpTaxPackageEvent" e WHERE e."packageId" = NEW."id"
           AND e."eventKind" = CASE NEW."packageStatus" WHEN 'RECEIVED' THEN 'RECEIPT' ELSE NEW."packageStatus" END
           AND (NEW."packageStatus" <> 'RECEIVED' OR e."incomingNumber" = NEW."incomingNumber")) THEN
        RAISE EXCEPTION 'ERP_TAX_PACKAGE_FIXED: the authority''s answer is recorded first';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_tax_package_guard BEFORE INSERT OR UPDATE ON "ErpTaxPackage" FOR EACH ROW EXECUTE FUNCTION erp_tax_package_guard();

-- ─── The filing register closes VAT and VIES only on an accepted package ───
CREATE OR REPLACE FUNCTION erp_filing_obligation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    a RECORD;
    book_taxpayer text;
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
       OR NEW."service" IS DISTINCT FROM OLD."service"
       OR NEW."periodLabel" IS DISTINCT FROM OLD."periodLabel"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a filing''s book, service and period never change';
    END IF;
    IF OLD."status" IN ('FILED', 'NOT_REQUIRED') THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a settled filing is final';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT ((OLD."status" = 'OPEN' AND NEW."status" IN ('HANDED_OFF', 'NOT_REQUIRED'))
             OR (OLD."status" = 'HANDED_OFF' AND NEW."status" = 'FILED')) THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a filing moves only forward';
    END IF;
    IF OLD."status" = 'HANDED_OFF' AND (NEW."authorityId" IS DISTINCT FROM OLD."authorityId"
       OR NEW."handedOffAt" IS DISTINCT FROM OLD."handedOffAt"
       OR NEW."handedOffByUserId" IS DISTINCT FROM OLD."handedOffByUserId") THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a handoff is never rewritten';
    END IF;
    IF NEW."status" = 'HANDED_OFF' AND OLD."status" = 'OPEN' THEN
        SELECT "status", "validFrom", "validTo", "services", "taxpayerId" INTO a
          FROM "ErpNapAuthority" WHERE "id" = NEW."authorityId" AND "tenantId" = NEW."tenantId";
        SELECT "taxpayerId" INTO book_taxpayer FROM "ErpBook" WHERE "id" = NEW."bookId";
        IF NOT FOUND OR a."status" IS DISTINCT FROM 'ACTIVE'
           OR current_date < a."validFrom" OR current_date > a."validTo"
           OR NOT (NEW."service" = ANY (a."services"))
           OR a."taxpayerId" IS DISTINCT FROM book_taxpayer THEN
            RAISE EXCEPTION 'ERP_NAP_AUTHORITY_NOT_LIVE: a handoff needs an active authority for this service and taxpayer';
        END IF;
    END IF;
    IF NEW."status" = 'FILED' AND OLD."status" <> 'FILED' AND NEW."service" IN ('VAT_RETURN', 'VIES_RETURN') AND NOT EXISTS (
        SELECT 1 FROM "ErpTaxPackage" p
         WHERE p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."taxService" = NEW."service"::text AND p."periodCode" = NEW."periodLabel"
           AND p."packageStatus" = 'ACCEPTED' AND p."incomingNumber" = NEW."filingReference") THEN
        RAISE EXCEPTION 'ERP_FILING_NEEDS_PROCESSING_DECISION: an incoming number is not an acceptance';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── Privileges ────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpTaxRulesetReview", "ErpTaxApproverSetting", "ErpTaxCoefficient", "ErpTaxEntry", "ErpTaxFilerProfile", "ErpTaxPackage", "ErpTaxPackageFile", "ErpTaxPackageEvent", "ErpTaxBridgeSignoff" TO app_user;
        REVOKE DELETE ON "ErpTaxRulesetReview", "ErpTaxApproverSetting", "ErpTaxCoefficient", "ErpTaxEntry", "ErpTaxFilerProfile", "ErpTaxPackage", "ErpTaxPackageFile", "ErpTaxPackageEvent", "ErpTaxBridgeSignoff" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpTaxRulesetReview', 'ErpTaxApproverSetting', 'ErpTaxCoefficient', 'ErpTaxEntry', 'ErpTaxFilerProfile', 'ErpTaxPackage', 'ErpTaxPackageFile', 'ErpTaxPackageEvent', 'ErpTaxBridgeSignoff']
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

-- A filing is handed off and answered by its own steps, never inserted so.
CREATE OR REPLACE FUNCTION erp_filing_obligation_starts_open() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."status" <> 'OPEN' THEN
        RAISE EXCEPTION 'ERP_FILING_FIXED: a filing starts open';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_filing_obligation_starts_open BEFORE INSERT ON "ErpFilingObligation" FOR EACH ROW EXECUTE FUNCTION erp_filing_obligation_starts_open();
