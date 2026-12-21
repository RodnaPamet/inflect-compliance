-- Inflect Business P14.1: ERP master records.
--
-- ERP's own customers, suppliers, tax registrations, units and items, the
-- explicit mappings that name a CRM record, and the import batches that wrote
-- any of them. ERP runs alone: nothing here keys into CRM, GRC or Audit. A
-- CRM record is named by a mapping (a plain id, no foreign key), and a
-- supplier names the GRC vendor it is by a plain id, one supplier per vendor.
--
-- Additive only: seven new tables and eight enums. Nothing reads them unless
-- a workspace holds ERP, and no workspace in production does.

-- CreateEnum
CREATE TYPE "ErpRecordStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ErpRecordSource" AS ENUM ('DIRECT', 'IMPORT');

-- CreateEnum
CREATE TYPE "ErpPartyKind" AS ENUM ('COMPANY', 'PERSON');

-- CreateEnum
CREATE TYPE "ErpTaxRegistrationKind" AS ENUM ('VAT', 'COMPANY');

-- CreateEnum
CREATE TYPE "ErpItemKind" AS ENUM ('GOODS', 'SERVICE');

-- CreateEnum
CREATE TYPE "ErpCrmMappingEntity" AS ENUM ('CRM_ACCOUNT', 'CRM_PRODUCT');

-- CreateEnum
CREATE TYPE "ErpCrmMappingState" AS ENUM ('EFFECTIVE', 'REPLACED', 'UNLINKED');

-- CreateEnum
CREATE TYPE "ErpImportKind" AS ENUM ('CUSTOMERS', 'SUPPLIERS', 'ITEMS');

-- CreateTable
CREATE TABLE "ErpCustomer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerNumber" INTEGER NOT NULL,
    "legalName" TEXT NOT NULL,
    "legalNameKey" TEXT NOT NULL,
    "partyKind" "ErpPartyKind" NOT NULL DEFAULT 'COMPANY',
    "countryCode" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "status" "ErpRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "ErpRecordSource" NOT NULL DEFAULT 'DIRECT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpSupplier" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "supplierNumber" INTEGER NOT NULL,
    "legalName" TEXT NOT NULL,
    "legalNameKey" TEXT NOT NULL,
    "partyKind" "ErpPartyKind" NOT NULL DEFAULT 'COMPANY',
    "countryCode" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "paymentTermsDays" INTEGER NOT NULL DEFAULT 30,
    "vendorId" TEXT,
    "status" "ErpRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "ErpRecordSource" NOT NULL DEFAULT 'DIRECT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpSupplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpTaxRegistration" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT,
    "supplierId" TEXT,
    "registrationKind" "ErpTaxRegistrationKind" NOT NULL,
    "countryCode" TEXT NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpTaxRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpUnit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "quantityDecimals" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "itemLabel" TEXT NOT NULL,
    "itemLabelKey" TEXT NOT NULL,
    "itemKind" "ErpItemKind" NOT NULL DEFAULT 'GOODS',
    "unitId" TEXT NOT NULL,
    "listPrice" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "vatRateBp" INTEGER NOT NULL,
    "status" "ErpRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "ErpRecordSource" NOT NULL DEFAULT 'DIRECT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCrmMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "crmEntity" "ErpCrmMappingEntity" NOT NULL,
    "crmRecordId" TEXT NOT NULL,
    "customerId" TEXT,
    "itemId" TEXT,
    "state" "ErpCrmMappingState" NOT NULL DEFAULT 'EFFECTIVE',
    "replacesMappingId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedByUserId" TEXT,

    CONSTRAINT "ErpCrmMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpImportBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "importKind" "ErpImportKind" NOT NULL,
    "importKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "createdCount" INTEGER NOT NULL,
    "unchangedCount" INTEGER NOT NULL,
    "conflictCount" INTEGER NOT NULL,
    "refusedCount" INTEGER NOT NULL,
    "outcomesJson" JSONB NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpCustomer_tenantId_status_legalNameKey_idx" ON "ErpCustomer"("tenantId", "status", "legalNameKey");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCustomer_tenantId_id_key" ON "ErpCustomer"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCustomer_tenantId_customerNumber_key" ON "ErpCustomer"("tenantId", "customerNumber");

-- CreateIndex
CREATE INDEX "ErpSupplier_tenantId_status_legalNameKey_idx" ON "ErpSupplier"("tenantId", "status", "legalNameKey");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplier_tenantId_id_key" ON "ErpSupplier"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplier_tenantId_supplierNumber_key" ON "ErpSupplier"("tenantId", "supplierNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplier_tenantId_vendorId_key" ON "ErpSupplier"("tenantId", "vendorId");

-- CreateIndex
CREATE INDEX "ErpTaxRegistration_tenantId_customerId_idx" ON "ErpTaxRegistration"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "ErpTaxRegistration_tenantId_supplierId_idx" ON "ErpTaxRegistration"("tenantId", "supplierId");

-- CreateIndex
CREATE INDEX "ErpTaxRegistration_tenantId_registrationKind_countryCode_re_idx" ON "ErpTaxRegistration"("tenantId", "registrationKind", "countryCode", "registrationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpUnit_tenantId_id_key" ON "ErpUnit"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpUnit_tenantId_unitCode_key" ON "ErpUnit"("tenantId", "unitCode");

-- CreateIndex
CREATE INDEX "ErpItem_tenantId_unitId_idx" ON "ErpItem"("tenantId", "unitId");

-- CreateIndex
CREATE INDEX "ErpItem_tenantId_status_itemLabelKey_idx" ON "ErpItem"("tenantId", "status", "itemLabelKey");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItem_tenantId_id_key" ON "ErpItem"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItem_tenantId_sku_key" ON "ErpItem"("tenantId", "sku");

-- CreateIndex
CREATE INDEX "ErpCrmMapping_tenantId_crmEntity_crmRecordId_idx" ON "ErpCrmMapping"("tenantId", "crmEntity", "crmRecordId");

-- CreateIndex
CREATE INDEX "ErpCrmMapping_tenantId_customerId_idx" ON "ErpCrmMapping"("tenantId", "customerId");

-- CreateIndex
CREATE INDEX "ErpCrmMapping_tenantId_itemId_idx" ON "ErpCrmMapping"("tenantId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCrmMapping_tenantId_id_key" ON "ErpCrmMapping"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCrmMapping_tenantId_commandId_key" ON "ErpCrmMapping"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpImportBatch_tenantId_createdAt_idx" ON "ErpImportBatch"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpImportBatch_tenantId_importKey_key" ON "ErpImportBatch"("tenantId", "importKey");

-- AddForeignKey
ALTER TABLE "ErpCustomer" ADD CONSTRAINT "ErpCustomer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSupplier" ADD CONSTRAINT "ErpSupplier_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpTaxRegistration" ADD CONSTRAINT "ErpTaxRegistration_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpTaxRegistration" ADD CONSTRAINT "ErpTaxRegistration_tenantId_customerId_fkey" FOREIGN KEY ("tenantId", "customerId") REFERENCES "ErpCustomer"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpTaxRegistration" ADD CONSTRAINT "ErpTaxRegistration_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId", "supplierId") REFERENCES "ErpSupplier"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpUnit" ADD CONSTRAINT "ErpUnit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItem" ADD CONSTRAINT "ErpItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItem" ADD CONSTRAINT "ErpItem_tenantId_unitId_fkey" FOREIGN KEY ("tenantId", "unitId") REFERENCES "ErpUnit"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCrmMapping" ADD CONSTRAINT "ErpCrmMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCrmMapping" ADD CONSTRAINT "ErpCrmMapping_tenantId_customerId_fkey" FOREIGN KEY ("tenantId", "customerId") REFERENCES "ErpCustomer"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCrmMapping" ADD CONSTRAINT "ErpCrmMapping_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpImportBatch" ADD CONSTRAINT "ErpImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "ErpCustomer" ADD CONSTRAINT "ErpCustomer_shape"
    CHECK (
        "customerNumber" >= 1
        AND length(btrim("legalName")) BETWEEN 1 AND 300
        AND length("legalNameKey") BETWEEN 1 AND 300
        AND "countryCode" ~ '^[A-Z]{2}$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "version" >= 1
    );

ALTER TABLE "ErpSupplier" ADD CONSTRAINT "ErpSupplier_shape"
    CHECK (
        "supplierNumber" >= 1
        AND length(btrim("legalName")) BETWEEN 1 AND 300
        AND length("legalNameKey") BETWEEN 1 AND 300
        AND "countryCode" ~ '^[A-Z]{2}$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "paymentTermsDays" BETWEEN 0 AND 365
        AND ("vendorId" IS NULL OR length("vendorId") BETWEEN 1 AND 64)
        AND "version" >= 1
    );

ALTER TABLE "ErpTaxRegistration" ADD CONSTRAINT "ErpTaxRegistration_shape"
    CHECK (
        num_nonnulls("customerId", "supplierId") = 1
        AND "countryCode" ~ '^[A-Z]{2}$'
        AND "registrationNumber" ~ '^[A-Z0-9]{2,20}$'
        AND ("validTo" IS NULL OR "validTo" >= "validFrom")
    );

-- One live registration of a kind and number per workspace: two parties
-- claiming one VAT number is a duplicate to resolve, never two records.
CREATE UNIQUE INDEX "ErpTaxRegistration_one_live_number"
    ON "ErpTaxRegistration"("tenantId", "registrationKind", "countryCode", "registrationNumber")
    WHERE "validTo" IS NULL;

ALTER TABLE "ErpUnit" ADD CONSTRAINT "ErpUnit_shape"
    CHECK (
        length(btrim("unitCode")) BETWEEN 1 AND 10
        AND length(btrim("unitLabel")) BETWEEN 1 AND 60
        AND "quantityDecimals" BETWEEN 0 AND 6
        AND "version" >= 1
    );

ALTER TABLE "ErpItem" ADD CONSTRAINT "ErpItem_shape"
    CHECK (
        "sku" ~ '^[A-Za-z0-9._/-]{1,40}$'
        AND length(btrim("itemLabel")) BETWEEN 1 AND 300
        AND length("itemLabelKey") BETWEEN 1 AND 300
        AND "listPrice" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "vatRateBp" BETWEEN 0 AND 10000
        AND "version" >= 1
    );

ALTER TABLE "ErpCrmMapping" ADD CONSTRAINT "ErpCrmMapping_shape"
    CHECK (
        (("crmEntity" = 'CRM_ACCOUNT' AND "customerId" IS NOT NULL AND "itemId" IS NULL)
         OR ("crmEntity" = 'CRM_PRODUCT' AND "itemId" IS NOT NULL AND "customerId" IS NULL))
        AND length("crmRecordId") BETWEEN 1 AND 64
        AND (("state" = 'EFFECTIVE') = ("endedAt" IS NULL))
        AND length("commandId") BETWEEN 8 AND 200
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
    );

-- One mapping in force per CRM record, per ERP customer and per ERP item.
CREATE UNIQUE INDEX "ErpCrmMapping_one_effective_per_crm_record"
    ON "ErpCrmMapping"("tenantId", "crmEntity", "crmRecordId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "ErpCrmMapping_one_effective_per_customer"
    ON "ErpCrmMapping"("tenantId", "customerId")
    WHERE "state" = 'EFFECTIVE' AND "customerId" IS NOT NULL;
CREATE UNIQUE INDEX "ErpCrmMapping_one_effective_per_item"
    ON "ErpCrmMapping"("tenantId", "itemId")
    WHERE "state" = 'EFFECTIVE' AND "itemId" IS NOT NULL;

ALTER TABLE "ErpImportBatch" ADD CONSTRAINT "ErpImportBatch_shape"
    CHECK (
        length("importKey") BETWEEN 8 AND 200
        AND "fingerprint" ~ '^[0-9a-f]{64}$'
        AND "lineCount" BETWEEN 1 AND 5000
        AND "createdCount" >= 0 AND "unchangedCount" >= 0 AND "conflictCount" >= 0 AND "refusedCount" >= 0
        AND "createdCount" + "unchangedCount" + "conflictCount" + "refusedCount" = "lineCount"
        AND jsonb_typeof("outcomesJson") = 'array'
    );

-- Every ERP row keeps its workspace.
CREATE OR REPLACE FUNCTION erp_tenant_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'ERP_TENANT_FIXED: an ERP row never changes workspace';
    END IF;
    RETURN NEW;
END;
$$;

-- A customer or supplier keeps its number and who wrote it; a supplier's
-- vendor, once named, stays (a different vendor is a different supplier).
CREATE OR REPLACE FUNCTION erp_party_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'ERP_TENANT_FIXED: an ERP row never changes workspace';
    END IF;
    -- Nested, never `AND`: plpgsql evaluates both operands, and the other
    -- table's row has no such column.
    IF TG_TABLE_NAME = 'ErpCustomer' THEN
        IF NEW."customerNumber" IS DISTINCT FROM OLD."customerNumber" THEN
            RAISE EXCEPTION 'ERP_PARTY_FIXED: a customer keeps its number';
        END IF;
    END IF;
    IF TG_TABLE_NAME = 'ErpSupplier' THEN
        IF NEW."supplierNumber" IS DISTINCT FROM OLD."supplierNumber" THEN
            RAISE EXCEPTION 'ERP_PARTY_FIXED: a supplier keeps its number';
        END IF;
        IF OLD."vendorId" IS NOT NULL AND NEW."vendorId" IS DISTINCT FROM OLD."vendorId" THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_VENDOR_FIXED: a supplier keeps the vendor it names';
        END IF;
    END IF;
    IF NEW."source" IS DISTINCT FROM OLD."source" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
        RAISE EXCEPTION 'ERP_PARTY_FIXED: a record keeps how it was written';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_customer_guard ON "ErpCustomer";
CREATE TRIGGER erp_customer_guard BEFORE UPDATE ON "ErpCustomer"
    FOR EACH ROW EXECUTE FUNCTION erp_party_guard();
DROP TRIGGER IF EXISTS erp_supplier_guard ON "ErpSupplier";
CREATE TRIGGER erp_supplier_guard BEFORE UPDATE ON "ErpSupplier"
    FOR EACH ROW EXECUTE FUNCTION erp_party_guard();

-- A tax registration is written once; it may only be ended, once, on or
-- after the day it began.
CREATE OR REPLACE FUNCTION erp_tax_registration_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'validTo') IS DISTINCT FROM (to_jsonb(OLD) - 'validTo') THEN
        RAISE EXCEPTION 'ERP_TAX_REGISTRATION_FIXED: a registration is never rewritten';
    END IF;
    IF OLD."validTo" IS NOT NULL AND NEW."validTo" IS DISTINCT FROM OLD."validTo" THEN
        RAISE EXCEPTION 'ERP_TAX_REGISTRATION_FIXED: an ended registration stays ended';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_tax_registration_guard ON "ErpTaxRegistration";
CREATE TRIGGER erp_tax_registration_guard BEFORE UPDATE ON "ErpTaxRegistration"
    FOR EACH ROW EXECUTE FUNCTION erp_tax_registration_guard();

DROP TRIGGER IF EXISTS erp_unit_guard ON "ErpUnit";
CREATE TRIGGER erp_unit_guard BEFORE UPDATE ON "ErpUnit"
    FOR EACH ROW EXECUTE FUNCTION erp_tenant_fixed();
DROP TRIGGER IF EXISTS erp_item_guard ON "ErpItem";
CREATE TRIGGER erp_item_guard BEFORE UPDATE ON "ErpItem"
    FOR EACH ROW EXECUTE FUNCTION erp_tenant_fixed();

-- A mapping is written once and moves only from EFFECTIVE, once, to REPLACED
-- or UNLINKED, stamping when and by whom.
CREATE OR REPLACE FUNCTION erp_crm_mapping_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'state' - 'endedAt' - 'endedByUserId') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'endedAt' - 'endedByUserId') THEN
        RAISE EXCEPTION 'ERP_CRM_MAPPING_FIXED: a mapping is never rewritten';
    END IF;
    IF OLD."state" <> 'EFFECTIVE' THEN
        RAISE EXCEPTION 'ERP_CRM_MAPPING_FIXED: an ended mapping stays ended';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_crm_mapping_guard ON "ErpCrmMapping";
CREATE TRIGGER erp_crm_mapping_guard BEFORE UPDATE ON "ErpCrmMapping"
    FOR EACH ROW EXECUTE FUNCTION erp_crm_mapping_guard();

CREATE OR REPLACE FUNCTION erp_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_WRITTEN_ONCE: % rows are never changed', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS erp_import_batch_guard ON "ErpImportBatch";
CREATE TRIGGER erp_import_batch_guard BEFORE UPDATE ON "ErpImportBatch"
    FOR EACH ROW EXECUTE FUNCTION erp_written_once();

-- Master records are archived, never deleted, by the application. A tenant
-- purge, run by the owning role, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpCustomer", "ErpSupplier", "ErpTaxRegistration", "ErpUnit", "ErpItem", "ErpCrmMapping", "ErpImportBatch" TO app_user;
        REVOKE DELETE ON "ErpCustomer", "ErpSupplier", "ErpTaxRegistration", "ErpUnit", "ErpItem", "ErpCrmMapping", "ErpImportBatch" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and ERP's RESTRICTIVE module policy, as on CRM's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpCustomer', 'ErpSupplier', 'ErpTaxRegistration', 'ErpUnit', 'ErpItem', 'ErpCrmMapping', 'ErpImportBatch']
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
