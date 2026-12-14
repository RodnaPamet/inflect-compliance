-- Inflect Business P06.1: CRM quotes.
--
-- A deal's offer is a numbered quote with numbered revisions. A revision is
-- frozen when it is written: its lines, unit prices and quantities as entered,
-- the buyer and seller as offered, the template, the rounding rule, the totals
-- and the SHA-256 of all of it. Repricing writes a new revision, which
-- supersedes the live one in the same transaction; at most one revision of a
-- quote is live and at most one is ever accepted. A product is a catalogue
-- entry a line copies from; nothing reads it to price or print a line.
-- Amounts are integer counts of the currency's minor units.
--
-- Additive only: five new tables, two enums and nine timeline kinds. Nothing
-- reads them unless a workspace holds CRM, and no workspace in production does.

-- CreateEnum
CREATE TYPE "CrmQuoteRevisionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "CrmQuotePriceBasis" AS ENUM ('NET', 'GROSS');

-- AlterEnum
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_CREATED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_REVISED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_SUBMITTED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_APPROVED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_RETURNED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_PRESENTED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_ACCEPTED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_DECLINED';
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'QUOTE_EXPIRED';

-- CreateTable
CREATE TABLE "CrmProduct" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "productNameKey" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "unitPrice" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "taxRateBp" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuoteSettings" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sellerJson" JSONB NOT NULL DEFAULT '{}',
    "defaultValidityDays" INTEGER NOT NULL DEFAULT 30,
    "defaultTaxRateBp" INTEGER NOT NULL DEFAULT 2000,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmQuoteSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "quoteNumber" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "latestRevision" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createKey" TEXT,
    "createFingerprint" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuoteRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "status" "CrmQuoteRevisionStatus" NOT NULL DEFAULT 'DRAFT',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currency" TEXT NOT NULL,
    "priceBasis" "CrmQuotePriceBasis" NOT NULL,
    "roundingRule" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "validUntil" DATE NOT NULL,
    "buyerJson" JSONB NOT NULL,
    "sellerJson" JSONB NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "taxBreakdownJson" JSONB NOT NULL,
    "maxDiscountBp" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmQuoteRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmQuoteLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" TEXT,
    "lineLabel" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "quantity" TEXT NOT NULL,
    "unitPrice" TEXT NOT NULL,
    "listUnitPrice" TEXT,
    "discountBp" INTEGER NOT NULL,
    "taxRateBp" INTEGER NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmQuoteLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmProduct_tenantId_active_productNameKey_idx" ON "CrmProduct"("tenantId", "active", "productNameKey");

-- CreateIndex
CREATE UNIQUE INDEX "CrmProduct_tenantId_id_key" ON "CrmProduct"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteSettings_tenantId_key" ON "CrmQuoteSettings"("tenantId");

-- CreateIndex
CREATE INDEX "CrmQuote_tenantId_dealId_idx" ON "CrmQuote"("tenantId", "dealId");

-- CreateIndex
CREATE INDEX "CrmQuote_tenantId_updatedAt_idx" ON "CrmQuote"("tenantId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuote_tenantId_id_key" ON "CrmQuote"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuote_tenantId_quoteNumber_key" ON "CrmQuote"("tenantId", "quoteNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuote_tenantId_createKey_key" ON "CrmQuote"("tenantId", "createKey");

-- CreateIndex
CREATE INDEX "CrmQuoteRevision_tenantId_status_statusChangedAt_idx" ON "CrmQuoteRevision"("tenantId", "status", "statusChangedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteRevision_tenantId_id_key" ON "CrmQuoteRevision"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteRevision_tenantId_quoteId_revisionNumber_key" ON "CrmQuoteRevision"("tenantId", "quoteId", "revisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteRevision_tenantId_commandId_key" ON "CrmQuoteRevision"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmQuoteLine_tenantId_productId_idx" ON "CrmQuoteLine"("tenantId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteLine_tenantId_revisionId_position_key" ON "CrmQuoteLine"("tenantId", "revisionId", "position");

-- AddForeignKey
ALTER TABLE "CrmProduct" ADD CONSTRAINT "CrmProduct_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteSettings" ADD CONSTRAINT "CrmQuoteSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuote" ADD CONSTRAINT "CrmQuote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuote" ADD CONSTRAINT "CrmQuote_tenantId_dealId_fkey" FOREIGN KEY ("tenantId", "dealId") REFERENCES "CrmDeal"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteRevision" ADD CONSTRAINT "CrmQuoteRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteRevision" ADD CONSTRAINT "CrmQuoteRevision_tenantId_quoteId_fkey" FOREIGN KEY ("tenantId", "quoteId") REFERENCES "CrmQuote"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteLine" ADD CONSTRAINT "CrmQuoteLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteLine" ADD CONSTRAINT "CrmQuoteLine_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteLine" ADD CONSTRAINT "CrmQuoteLine_tenantId_productId_fkey" FOREIGN KEY ("tenantId", "productId") REFERENCES "CrmProduct"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "CrmProduct" ADD CONSTRAINT "CrmProduct_shape"
    CHECK (
        length(btrim("productName")) BETWEEN 1 AND 200
        AND length(btrim("unitLabel")) BETWEEN 1 AND 20
        AND "unitPrice" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "taxRateBp" BETWEEN 0 AND 10000
        AND "version" >= 1
    );

ALTER TABLE "CrmQuoteSettings" ADD CONSTRAINT "CrmQuoteSettings_shape"
    CHECK (
        jsonb_typeof("sellerJson") = 'object'
        AND "defaultValidityDays" BETWEEN 1 AND 365
        AND "defaultTaxRateBp" BETWEEN 0 AND 10000
        AND "version" >= 1
    );

ALTER TABLE "CrmQuote" ADD CONSTRAINT "CrmQuote_shape"
    CHECK (
        "quoteNumber" >= 1
        AND "currency" ~ '^[A-Z]{3}$'
        AND "latestRevision" >= 1
        AND "version" >= 1
        AND ("createKey" IS NULL OR length("createKey") BETWEEN 8 AND 200)
        AND (("createKey" IS NULL) = ("createFingerprint" IS NULL))
        AND ("createFingerprint" IS NULL OR "createFingerprint" ~ '^[0-9a-f]{64}$')
    );

-- A quote keeps its workspace, its deal, its number, its currency and the
-- command that opened it, and its newest revision number only grows.
CREATE OR REPLACE FUNCTION crm_quote_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    IF NEW."dealId" IS DISTINCT FROM OLD."dealId"
       OR NEW."quoteNumber" IS DISTINCT FROM OLD."quoteNumber"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."createKey" IS DISTINCT FROM OLD."createKey"
       OR NEW."createFingerprint" IS DISTINCT FROM OLD."createFingerprint"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'CRM_QUOTE_FIXED: a quote keeps its deal, number, currency and opening command';
    END IF;
    IF NEW."latestRevision" < OLD."latestRevision" THEN
        RAISE EXCEPTION 'CRM_QUOTE_FIXED: a quote''s newest revision number only grows';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_guard ON "CrmQuote";
CREATE TRIGGER crm_quote_guard
    BEFORE UPDATE ON "CrmQuote"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_guard();

ALTER TABLE "CrmQuoteRevision" ADD CONSTRAINT "CrmQuoteRevision_shape"
    CHECK (
        "revisionNumber" >= 1
        AND "currency" ~ '^[A-Z]{3}$'
        AND "roundingRule" ~ '^[A-Z_]{1,40}/[0-9]{1,4}$'
        AND "templateVersion" ~ '^[a-z-]{1,40}/[0-9]{1,4}$'
        AND jsonb_typeof("buyerJson") = 'object'
        AND jsonb_typeof("sellerJson") = 'object'
        AND jsonb_typeof("taxBreakdownJson") = 'array'
        AND "lineCount" BETWEEN 1 AND 100
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "taxMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "taxMinor"
        AND "maxDiscountBp" BETWEEN 0 AND 10000
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND length("commandId") BETWEEN 8 AND 200
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
    );

-- At most one live revision per quote (a reprice supersedes the live one
-- first), and at most one accepted revision, ever.
CREATE UNIQUE INDEX "CrmQuoteRevision_one_live_per_quote"
    ON "CrmQuoteRevision"("tenantId", "quoteId")
    WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED');
CREATE UNIQUE INDEX "CrmQuoteRevision_one_accepted_per_quote"
    ON "CrmQuoteRevision"("tenantId", "quoteId")
    WHERE "status" = 'ACCEPTED';

-- A revision is written as a DRAFT in its quote's currency, never after the
-- quote has an accepted revision. Once written, only its status moves, along
-- the decision graph, and ACCEPTED, DECLINED, EXPIRED and SUPERSEDED are final.
CREATE OR REPLACE FUNCTION crm_quote_revision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    quote_currency text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'CRM_QUOTE_REVISION_STATE: a revision is written as a draft';
        END IF;
        SELECT "currency" INTO quote_currency
          FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
        IF quote_currency IS DISTINCT FROM NEW."currency" THEN
            RAISE EXCEPTION 'CRM_QUOTE_REVISION_CURRENCY: a revision is priced in its quote''s currency';
        END IF;
        IF EXISTS (SELECT 1 FROM "CrmQuoteRevision"
                    WHERE "tenantId" = NEW."tenantId" AND "quoteId" = NEW."quoteId" AND "status" = 'ACCEPTED') THEN
            RAISE EXCEPTION 'CRM_QUOTE_ACCEPTED: an accepted quote takes no new revision';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'status' - 'statusChangedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'statusChangedAt') THEN
        RAISE EXCEPTION 'CRM_QUOTE_REVISION_FROZEN: a revision''s content is never changed';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
           (OLD."status" = 'DRAFT' AND NEW."status" IN ('PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('APPROVED', 'DRAFT', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'APPROVED' AND NEW."status" IN ('PRESENTED', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'PRESENTED' AND NEW."status" IN ('ACCEPTED', 'DECLINED', 'SUPERSEDED', 'EXPIRED'))
    ) THEN
        RAISE EXCEPTION 'CRM_QUOTE_REVISION_TRANSITION: % cannot move to %', OLD."status", NEW."status";
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_revision_guard ON "CrmQuoteRevision";
CREATE TRIGGER crm_quote_revision_guard
    BEFORE INSERT OR UPDATE ON "CrmQuoteRevision"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_revision_guard();

ALTER TABLE "CrmQuoteLine" ADD CONSTRAINT "CrmQuoteLine_shape"
    CHECK (
        "position" BETWEEN 1 AND 100
        AND length(btrim("lineLabel")) BETWEEN 1 AND 500
        AND length(btrim("unitLabel")) BETWEEN 1 AND 20
        AND "quantity" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "quantity" !~ '^0+(\.0+)?$'
        AND "unitPrice" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND ("listUnitPrice" IS NULL OR "listUnitPrice" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$')
        AND (("productId" IS NULL) = ("listUnitPrice" IS NULL))
        AND "discountBp" BETWEEN 0 AND 10000
        AND "taxRateBp" BETWEEN 0 AND 10000
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "taxMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "taxMinor"
    );

-- A line is written into a draft revision, within the line count the revision
-- declared, and never changed.
CREATE OR REPLACE FUNCTION crm_quote_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev_status "CrmQuoteRevisionStatus";
    rev_lines integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_QUOTE_LINE_FROZEN: a quote line is never changed';
    END IF;
    SELECT "status", "lineCount" INTO rev_status, rev_lines
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF rev_status IS DISTINCT FROM 'DRAFT' OR NEW."position" > rev_lines THEN
        RAISE EXCEPTION 'CRM_QUOTE_LINE_FROZEN: a line is written with its draft revision, within its line count';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_line_guard ON "CrmQuoteLine";
CREATE TRIGGER crm_quote_line_guard
    BEFORE INSERT OR UPDATE ON "CrmQuoteLine"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_line_guard();

-- A product keeps its workspace.
CREATE OR REPLACE FUNCTION crm_product_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_product_guard ON "CrmProduct";
CREATE TRIGGER crm_product_guard
    BEFORE UPDATE ON "CrmProduct"
    FOR EACH ROW EXECUTE FUNCTION crm_product_guard();
DROP TRIGGER IF EXISTS crm_quote_settings_guard ON "CrmQuoteSettings";
CREATE TRIGGER crm_quote_settings_guard
    BEFORE UPDATE ON "CrmQuoteSettings"
    FOR EACH ROW EXECUTE FUNCTION crm_product_guard();

-- Products, settings, quotes, revisions and lines are never deleted by the
-- application: a product is retired, a revision superseded. A tenant purge,
-- run by the owning role's referential actions, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmProduct", "CrmQuoteSettings", "CrmQuote", "CrmQuoteRevision", "CrmQuoteLine" TO app_user;
        REVOKE DELETE ON "CrmProduct", "CrmQuoteSettings", "CrmQuote", "CrmQuoteRevision", "CrmQuoteLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P04.1's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmProduct', 'CrmQuoteSettings', 'CrmQuote', 'CrmQuoteRevision', 'CrmQuoteLine']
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
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
