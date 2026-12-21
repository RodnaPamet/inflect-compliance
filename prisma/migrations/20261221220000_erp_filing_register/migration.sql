-- Inflect Business P14.2b: ERP's НАП filing register and authorities.
--
-- The register lists what a book's taxpayer files with НАП, by service,
-- period, deadline and channel, under which authority. An authority records
-- that a representative may file services for a taxpayer: a vault REFERENCE
-- to the signing secret (never the secret), the delegation evidence, validity
-- of at most 365 days and its last check. It is requested by one person and
-- activated by another with a one-time code (only its hash is kept), and an
-- expired or revoked authority blocks every handoff at once, here as well as
-- in the usecase. Direct submission to НАП stays off (U17): every filing goes
-- through the signed portal handoff, and nothing here contacts НАП.
--
-- Both tables are regulatory records retained by the tenant purge: their only
-- foreign keys are to the Tenant tombstone, the (retained) book and each other.
--
-- Additive only: two new tables and four enums.

-- CreateEnum
CREATE TYPE "ErpFilingService" AS ENUM ('VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'SAF_T');

-- CreateEnum
CREATE TYPE "ErpFilingChannel" AS ENUM ('PORTAL_HANDOFF', 'NAP_DIRECT');

-- CreateEnum
CREATE TYPE "ErpFilingStatus" AS ENUM ('OPEN', 'HANDED_OFF', 'FILED', 'NOT_REQUIRED');

-- CreateEnum
CREATE TYPE "ErpNapAuthorityStatus" AS ENUM ('REQUESTED', 'ACTIVE', 'REVOKED');

-- CreateTable
CREATE TABLE "ErpFilingObligation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "service" "ErpFilingService" NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "deadline" DATE NOT NULL,
    "channel" "ErpFilingChannel" NOT NULL DEFAULT 'PORTAL_HANDOFF',
    "status" "ErpFilingStatus" NOT NULL DEFAULT 'OPEN',
    "authorityId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "handedOffAt" TIMESTAMP(3),
    "handedOffByUserId" TEXT,
    "filingReference" TEXT,
    "filedOn" DATE,
    "recordedByUserId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpFilingObligation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpNapAuthority" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "taxpayerId" TEXT NOT NULL,
    "representativeRef" TEXT NOT NULL,
    "services" "ErpFilingService"[],
    "channel" "ErpFilingChannel" NOT NULL DEFAULT 'PORTAL_HANDOFF',
    "secretRef" TEXT NOT NULL,
    "delegationEvidenceRef" TEXT NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE NOT NULL,
    "status" "ErpNapAuthorityStatus" NOT NULL DEFAULT 'REQUESTED',
    "activationCodeHash" TEXT,
    "activationCodeExpiresAt" TIMESTAMP(3),
    "requestedByUserId" TEXT NOT NULL,
    "activatedByUserId" TEXT,
    "activatedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "lastCheckOutcome" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revocationCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpNapAuthority_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpFilingObligation_tenantId_status_deadline_idx" ON "ErpFilingObligation"("tenantId", "status", "deadline");

-- CreateIndex
CREATE INDEX "ErpFilingObligation_tenantId_authorityId_idx" ON "ErpFilingObligation"("tenantId", "authorityId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpFilingObligation_bookId_service_periodLabel_key" ON "ErpFilingObligation"("bookId", "service", "periodLabel");

-- CreateIndex
CREATE INDEX "ErpNapAuthority_tenantId_taxpayerId_status_idx" ON "ErpNapAuthority"("tenantId", "taxpayerId", "status");

-- AddForeignKey
ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_authorityId_fkey" FOREIGN KEY ("authorityId") REFERENCES "ErpNapAuthority"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpNapAuthority" ADD CONSTRAINT "ErpNapAuthority_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "ErpNapAuthority" ADD CONSTRAINT "ErpNapAuthority_shape"
    CHECK ("taxpayerId" ~ '^[0-9]{9}([0-9]{4})?$'
       AND "secretRef" ~ '^vault://'
       AND cardinality("services") >= 1
       AND "validTo" >= "validFrom"
       AND "validTo" - "validFrom" <= 365
       AND ("activatedByUserId" IS NULL OR "activatedByUserId" <> "requestedByUserId")
       AND ("status" <> 'ACTIVE' OR ("activatedByUserId" IS NOT NULL AND "activatedAt" IS NOT NULL AND "activationCodeHash" IS NULL))
       AND (("status" = 'REVOKED') = ("revokedAt" IS NOT NULL AND "revokedByUserId" IS NOT NULL AND "revocationCode" IS NOT NULL))
       AND ("status" <> 'REVOKED' OR "activationCodeHash" IS NULL)
       AND ("activationCodeHash" IS NULL) = ("activationCodeExpiresAt" IS NULL)
       AND ("activationCodeHash" IS NULL OR "activationCodeHash" ~ '^[0-9a-f]{64}$')
       AND ("lastCheckOutcome" IS NULL OR "lastCheckOutcome" IN ('OK', 'MISMATCH', 'UNREACHABLE'))
       AND "version" >= 1);

ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_shape"
    CHECK ((("service" = 'CIT_ANNUAL_RETURN' AND "periodLabel" ~ '^[0-9]{4}$')
         OR ("service" <> 'CIT_ANNUAL_RETURN' AND "periodLabel" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'))
       AND ("status" NOT IN ('HANDED_OFF', 'FILED')
            OR ("authorityId" IS NOT NULL AND "handedOffAt" IS NOT NULL AND "handedOffByUserId" IS NOT NULL))
       AND (("status" = 'FILED') = ("filingReference" IS NOT NULL AND "filedOn" IS NOT NULL))
       AND "version" >= 1);

-- An authority's scope, secret reference, evidence and validity never change.
-- It moves only REQUESTED → ACTIVE, REQUESTED → REVOKED or ACTIVE → REVOKED;
-- a revoked authority is final, and a spent activation code never returns.
CREATE OR REPLACE FUNCTION erp_nap_authority_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."taxpayerId" IS DISTINCT FROM OLD."taxpayerId"
       OR NEW."representativeRef" IS DISTINCT FROM OLD."representativeRef"
       OR NEW."services" IS DISTINCT FROM OLD."services"
       OR NEW."channel" IS DISTINCT FROM OLD."channel"
       OR NEW."secretRef" IS DISTINCT FROM OLD."secretRef"
       OR NEW."delegationEvidenceRef" IS DISTINCT FROM OLD."delegationEvidenceRef"
       OR NEW."validFrom" IS DISTINCT FROM OLD."validFrom"
       OR NEW."validTo" IS DISTINCT FROM OLD."validTo"
       OR NEW."requestedByUserId" IS DISTINCT FROM OLD."requestedByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'ERP_NAP_AUTHORITY_FIXED: an authority''s scope, reference and validity never change';
    END IF;
    IF OLD."status" = 'REVOKED' THEN
        RAISE EXCEPTION 'ERP_NAP_AUTHORITY_FIXED: a revoked authority is final';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT ((OLD."status" = 'REQUESTED' AND NEW."status" IN ('ACTIVE', 'REVOKED'))
             OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'REVOKED')) THEN
        RAISE EXCEPTION 'ERP_NAP_AUTHORITY_FIXED: an authority moves only forward';
    END IF;
    IF NEW."activationCodeHash" IS NOT NULL AND NEW."activationCodeHash" IS DISTINCT FROM OLD."activationCodeHash" THEN
        RAISE EXCEPTION 'ERP_NAP_AUTHORITY_FIXED: an activation code is issued once';
    END IF;
    IF OLD."activatedByUserId" IS NOT NULL AND NEW."activatedByUserId" IS DISTINCT FROM OLD."activatedByUserId" THEN
        RAISE EXCEPTION 'ERP_NAP_AUTHORITY_FIXED: an activation is never rewritten';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_nap_authority_guard ON "ErpNapAuthority";
CREATE TRIGGER erp_nap_authority_guard BEFORE UPDATE ON "ErpNapAuthority"
    FOR EACH ROW EXECUTE FUNCTION erp_nap_authority_guard();

-- An obligation's book, service and period never change. It moves only
-- OPEN → HANDED_OFF, OPEN → NOT_REQUIRED or HANDED_OFF → FILED; a handoff
-- needs an authority that is ACTIVE today, covers the service and is for the
-- book's taxpayer, whatever the writer.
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
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_filing_obligation_guard ON "ErpFilingObligation";
CREATE TRIGGER erp_filing_obligation_guard BEFORE UPDATE ON "ErpFilingObligation"
    FOR EACH ROW EXECUTE FUNCTION erp_filing_obligation_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpFilingObligation", "ErpNapAuthority" TO app_user;
        REVOKE DELETE ON "ErpFilingObligation", "ErpNapAuthority" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpFilingObligation', 'ErpNapAuthority']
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
