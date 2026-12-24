-- Inflect Business P14.2a: ERP books, fiscal periods and accounting policies.
--
-- A book is one legal entity's accounting register. Its periods are calendar
-- months, opened in order and closed for good, each carrying the currency its
-- entries were kept in (BGN before 2026-01-01, EUR from it). Its accounting
-- policy is a timeline of approved revisions, each frozen when approved by a
-- person other than its drafter.
--
-- These are statutory accounting records (U21: ten years): the tenant purge
-- retains all three tables, so their only foreign keys are to the Tenant
-- tombstone and to each other, and people are named by plain ids.
--
-- Additive only: three new tables and four enums. Nothing reads them unless a
-- workspace holds ERP, and no workspace in production does.

-- CreateEnum
CREATE TYPE "ErpBookStatus" AS ENUM ('OPEN', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ErpPeriodStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "ErpVatStatus" AS ENUM ('REGISTERED', 'NOT_REGISTERED');

-- CreateEnum
CREATE TYPE "ErpPolicyStatus" AS ENUM ('DRAFT', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "ErpBook" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "entityLabel" TEXT NOT NULL,
    "taxpayerId" TEXT NOT NULL,
    "vatNumber" TEXT,
    "baseCurrency" TEXT NOT NULL DEFAULT 'EUR',
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Sofia',
    "status" "ErpBookStatus" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpBook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpFiscalPeriod" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "ErpPeriodStatus" NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpFiscalPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpAccountingPolicy" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "vatStatus" "ErpVatStatus" NOT NULL,
    "conversionRule" TEXT NOT NULL,
    "documentSeriesJson" JSONB NOT NULL,
    "timeZone" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" "ErpPolicyStatus" NOT NULL DEFAULT 'DRAFT',
    "draftedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectionCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpAccountingPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpBook_tenantId_status_idx" ON "ErpBook"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBook_tenantId_code_key" ON "ErpBook"("tenantId", "code");

-- CreateIndex
CREATE INDEX "ErpFiscalPeriod_tenantId_bookId_startsOn_idx" ON "ErpFiscalPeriod"("tenantId", "bookId", "startsOn");

-- CreateIndex
CREATE UNIQUE INDEX "ErpFiscalPeriod_bookId_periodCode_key" ON "ErpFiscalPeriod"("bookId", "periodCode");

-- CreateIndex
CREATE INDEX "ErpAccountingPolicy_tenantId_bookId_status_idx" ON "ErpAccountingPolicy"("tenantId", "bookId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ErpAccountingPolicy_bookId_revision_key" ON "ErpAccountingPolicy"("bookId", "revision");

-- AddForeignKey
ALTER TABLE "ErpBook" ADD CONSTRAINT "ErpBook_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpFiscalPeriod" ADD CONSTRAINT "ErpFiscalPeriod_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpFiscalPeriod" ADD CONSTRAINT "ErpFiscalPeriod_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpAccountingPolicy" ADD CONSTRAINT "ErpAccountingPolicy_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpAccountingPolicy" ADD CONSTRAINT "ErpAccountingPolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "ErpBook" ADD CONSTRAINT "ErpBook_shape"
    CHECK ("code" ~ '^[A-Z0-9]{2,12}$'
       AND "taxpayerId" ~ '^[0-9]{9}([0-9]{4})?$'
       AND ("vatNumber" IS NULL OR "vatNumber" ~ '^BG[0-9]{9,10}$')
       AND "baseCurrency" = 'EUR'
       AND char_length("entityLabel") BETWEEN 1 AND 200
       AND "version" >= 1);

-- A period is the calendar month its code names, kept in the currency of that
-- month: the lev before the euro changeover on 2026-01-01, the euro from it.
ALTER TABLE "ErpFiscalPeriod" ADD CONSTRAINT "ErpFiscalPeriod_shape"
    CHECK ("periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       AND "startsOn" = make_date(substr("periodCode", 1, 4)::int, substr("periodCode", 6, 2)::int, 1)
       AND "endsOn" = ("startsOn" + interval '1 month' - interval '1 day')::date
       AND "currency" = CASE WHEN "startsOn" < DATE '2026-01-01' THEN 'BGN' ELSE 'EUR' END
       AND ("status" = 'CLOSED') = ("closedAt" IS NOT NULL AND "closedByUserId" IS NOT NULL)
       AND "version" >= 1);

-- A revision is decided once, by somebody other than its drafter, and a
-- rejection carries its code.
ALTER TABLE "ErpAccountingPolicy" ADD CONSTRAINT "ErpAccountingPolicy_shape"
    CHECK ("revision" >= 1
       AND "conversionRule" IN ('BGN_EUR_FIXED/1')
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof("documentSeriesJson") = 'array'
       AND ("status" = 'DRAFT') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL)
       AND ("status" = 'REJECTED') = ("rejectionCode" IS NOT NULL)
       AND ("decidedByUserId" IS NULL OR "decidedByUserId" <> "draftedByUserId"));

-- One approved revision per book and effective date: the timeline has one
-- answer for every day.
CREATE UNIQUE INDEX "ErpAccountingPolicy_one_approved_per_day"
    ON "ErpAccountingPolicy"("bookId", "effectiveFrom") WHERE "status" = 'APPROVED';

-- A book's code, taxpayer and opening stamp never change.
CREATE OR REPLACE FUNCTION erp_book_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."code" IS DISTINCT FROM OLD."code"
       OR NEW."taxpayerId" IS DISTINCT FROM OLD."taxpayerId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'ERP_BOOK_FIXED: a book''s code and taxpayer never change';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_book_guard ON "ErpBook";
CREATE TRIGGER erp_book_guard BEFORE UPDATE ON "ErpBook"
    FOR EACH ROW EXECUTE FUNCTION erp_book_guard();

-- A period only closes, once, moving its version by one. A closed period
-- never reopens.
CREATE OR REPLACE FUNCTION erp_fiscal_period_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'status' - 'version' - 'closedAt' - 'closedByUserId')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'version' - 'closedAt' - 'closedByUserId') THEN
        RAISE EXCEPTION 'ERP_PERIOD_FIXED: a period''s month and currency never change';
    END IF;
    IF OLD."status" <> 'OPEN' OR NEW."status" <> 'CLOSED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PERIOD_FIXED: a period moves only from OPEN to CLOSED, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_fiscal_period_guard ON "ErpFiscalPeriod";
CREATE TRIGGER erp_fiscal_period_guard BEFORE UPDATE ON "ErpFiscalPeriod"
    FOR EACH ROW EXECUTE FUNCTION erp_fiscal_period_guard();

-- A revision's content is frozen at insert; it moves only from DRAFT, once,
-- to APPROVED or REJECTED. An approval never reaches into a closed period.
CREATE OR REPLACE FUNCTION erp_accounting_policy_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'status' - 'decidedByUserId' - 'decidedAt' - 'rejectionCode')
       IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'decidedByUserId' - 'decidedAt' - 'rejectionCode') THEN
        RAISE EXCEPTION 'ERP_POLICY_FIXED: a policy revision is never rewritten';
    END IF;
    IF OLD."status" <> 'DRAFT' OR NEW."status" NOT IN ('APPROVED', 'REJECTED') THEN
        RAISE EXCEPTION 'ERP_POLICY_FIXED: a policy revision is decided once';
    END IF;
    IF NEW."status" = 'APPROVED' AND EXISTS (
        SELECT 1 FROM "ErpFiscalPeriod" p
         WHERE p."bookId" = NEW."bookId" AND p."status" = 'CLOSED' AND p."endsOn" >= NEW."effectiveFrom") THEN
        RAISE EXCEPTION 'ERP_POLICY_IN_CLOSED_PERIOD: a policy cannot take effect inside a closed period';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_accounting_policy_guard ON "ErpAccountingPolicy";
CREATE TRIGGER erp_accounting_policy_guard BEFORE UPDATE ON "ErpAccountingPolicy"
    FOR EACH ROW EXECUTE FUNCTION erp_accounting_policy_guard();

-- Statutory records: the application never deletes them. A tenant purge
-- retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBook", "ErpFiscalPeriod", "ErpAccountingPolicy" TO app_user;
        REVOKE DELETE ON "ErpBook", "ErpFiscalPeriod", "ErpAccountingPolicy" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBook', 'ErpFiscalPeriod', 'ErpAccountingPolicy']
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
