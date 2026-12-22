-- Inflect Business P16.2: supplier bills, captured, read by OCR, reviewed and approved once.

-- CreateEnum
CREATE TYPE "ErpSupplierBillStatus" AS ENUM ('CAPTURED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "ErpSupplierBill" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "fileStorageKey" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "ocrProvider" TEXT NOT NULL,
    "readingJson" JSONB NOT NULL,
    "captureFlags" TEXT[],
    "status" "ErpSupplierBillStatus" NOT NULL DEFAULT 'CAPTURED',
    "billNumberKey" TEXT,
    "duplicateOfBillId" TEXT,
    "billNumber" TEXT,
    "documentDay" DATE,
    "dueDay" DATE,
    "currency" TEXT,
    "linesJson" JSONB,
    "netMinor" INTEGER,
    "vatMinor" INTEGER,
    "grossMinor" INTEGER,
    "payeeIbanHash" TEXT,
    "payeeIbanTail" TEXT,
    "expenseAccountCode" TEXT,
    "reviewFlags" TEXT[],
    "correctedFields" TEXT[],
    "rejectCode" TEXT,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "journalId" TEXT,
    "uploadedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSupplierBill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpSupplierBill_tenantId_bookId_status_createdAt_idx" ON "ErpSupplierBill"("tenantId", "bookId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ErpSupplierBill_tenantId_supplierId_billNumberKey_idx" ON "ErpSupplierBill"("tenantId", "supplierId", "billNumberKey");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplierBill_tenantId_commandId_key" ON "ErpSupplierBill"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplierBill_tenantId_bookId_fileSha256_key" ON "ErpSupplierBill"("tenantId", "bookId", "fileSha256");

-- AddForeignKey
ALTER TABLE "ErpSupplierBill" ADD CONSTRAINT "ErpSupplierBill_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── One payable bill per supplier and number ──────────────────────────────
-- A bill imported twice (a second scan, another file) is approved once.
CREATE UNIQUE INDEX "ErpSupplierBill_approved_number_key" ON "ErpSupplierBill"("tenantId", "supplierId", "billNumberKey") WHERE "status" = 'APPROVED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpSupplierBill" ADD CONSTRAINT "ErpSupplierBill_shape"
    CHECK ("fileSha256" ~ '^[0-9a-f]{64}$'
       AND starts_with("fileStorageKey", 'statutory/' || "tenantId" || '/')
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "sizeBytes" BETWEEN 1 AND 10485760
       AND "mimeType" IN ('application/pdf', 'image/png', 'image/jpeg', 'text/plain')
       AND char_length("ocrProvider") BETWEEN 1 AND 40
       AND "captureFlags" IS NOT NULL AND "reviewFlags" IS NOT NULL AND "correctedFields" IS NOT NULL
       AND "captureFlags" <@ ARRAY['LOW_CONFIDENCE', 'TOTALS_MISMATCH', 'IBAN_INVALID', 'IBAN_CHANGED', 'SUPPLIER_MISMATCH', 'DUPLICATE_NUMBER']::text[]
       AND "reviewFlags" <@ ARRAY['LOW_CONFIDENCE', 'TOTALS_MISMATCH', 'IBAN_INVALID', 'IBAN_CHANGED', 'SUPPLIER_MISMATCH', 'DUPLICATE_NUMBER']::text[]
       AND "correctedFields" <@ ARRAY['billNumber', 'currency', 'documentDay', 'dueDay', 'iban', 'lines', 'total']::text[]
       AND ("billNumberKey" IS NULL OR "billNumberKey" ~ '^[A-Z0-9]{1,40}$')
       AND ("journalId" IS NULL OR "status" = 'APPROVED')
       AND (("status" = 'CAPTURED') = ("decidedAt" IS NULL AND "decidedByUserId" IS NULL))
       AND (("status" = 'REJECTED') = ("rejectCode" IS NOT NULL))
       AND ("rejectCode" IS NULL OR "rejectCode" IN ('DUPLICATE', 'NOT_OURS', 'ILLEGIBLE', 'WRONG_SUPPLIER', 'OTHER'))
       AND ("status" = 'APPROVED' OR (cardinality("reviewFlags") = 0 AND cardinality("correctedFields") = 0))
       AND (("status" = 'APPROVED') = ("billNumber" IS NOT NULL AND "documentDay" IS NOT NULL AND "dueDay" IS NOT NULL
            AND "currency" IS NOT NULL AND "linesJson" IS NOT NULL AND "netMinor" IS NOT NULL AND "vatMinor" IS NOT NULL
            AND "grossMinor" IS NOT NULL AND "expenseAccountCode" IS NOT NULL))
       AND ("status" <> 'APPROVED' OR (
                "billNumberKey" IS NOT NULL
            AND "captureFlags" <@ "reviewFlags"
            AND "decidedByUserId" <> "uploadedByUserId"
            AND "currency" ~ '^[A-Z]{3}$'
            AND char_length("billNumber") BETWEEN 1 AND 40
            AND "netMinor" BETWEEN 0 AND 2000000000 AND "vatMinor" BETWEEN 0 AND 2000000000
            AND "grossMinor" = "netMinor" + "vatMinor" AND "grossMinor" >= 1
            AND "dueDay" >= "documentDay" AND "dueDay" <= "documentDay" + 365))
       AND ("status" = 'APPROVED' OR ("billNumber" IS NULL AND "payeeIbanHash" IS NULL AND "payeeIbanTail" IS NULL AND "currency" IS NULL))
       AND (("payeeIbanHash" IS NULL) = ("payeeIbanTail" IS NULL))
       AND ("payeeIbanTail" IS NULL OR "payeeIbanTail" ~ '^[A-Z0-9]{4}$')
       AND "version" >= 1);

-- ─── A supplier bill: read once, decided once ──────────────────────────────
-- What was uploaded and read never changes. A CAPTURED bill is APPROVED or
-- REJECTED once; an APPROVED bill gains its journal once and nothing else.
-- The book, the supplier and the stored file are this workspace's, and the
-- file's hash and storage key are the bill's.
CREATE OR REPLACE FUNCTION erp_supplier_bill_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    frozen text[] := ARRAY['id', 'tenantId', 'bookId', 'supplierId', 'fileRecordId', 'fileStorageKey', 'fileSha256', 'mimeType', 'sizeBytes',
                           'ocrProvider', 'readingJson', 'captureFlags', 'duplicateOfBillId', 'uploadedByUserId',
                           'commandId', 'commandHash', 'createdAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: the book is not this workspace''s';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpSupplier" s WHERE s."id" = NEW."supplierId" AND s."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: the supplier is not this workspace''s';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "FileRecord" f
                        WHERE f."id" = NEW."fileRecordId" AND f."tenantId" = NEW."tenantId" AND f."sha256" = NEW."fileSha256"
                          AND f."pathKey" = NEW."fileStorageKey") THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: the stored file is not this bill''s';
        END IF;
        IF NEW."status" <> 'CAPTURED' OR NEW."journalId" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: a bill is written captured';
        END IF;
        RETURN NEW;
    END IF;
    IF (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(NEW)) AS e(k, v) WHERE k = ANY (frozen))
       IS DISTINCT FROM (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(OLD)) AS e(k, v) WHERE k = ANY (frozen)) THEN
        RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: what was uploaded and read never changes';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: a change moves the version by one';
    END IF;
    IF OLD."status" = 'CAPTURED' THEN
        IF NEW."status" NOT IN ('APPROVED', 'REJECTED') OR NEW."journalId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: a captured bill is approved or rejected';
        END IF;
    ELSIF OLD."status" = 'APPROVED' THEN
        IF NEW."status" <> 'APPROVED' OR OLD."journalId" IS NOT NULL OR NEW."journalId" IS NULL
           OR (to_jsonb(NEW) - 'journalId' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'journalId' - 'version') THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: an approved bill gains its journal once';
        END IF;
    ELSE
        RAISE EXCEPTION 'ERP_SUPPLIER_BILL_FIXED: a rejected bill never changes';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_supplier_bill_guard ON "ErpSupplierBill";
CREATE TRIGGER erp_supplier_bill_guard BEFORE INSERT OR UPDATE ON "ErpSupplierBill"
    FOR EACH ROW EXECUTE FUNCTION erp_supplier_bill_guard();

-- Statutory records: the application deletes none. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpSupplierBill" TO app_user;
        REVOKE DELETE ON "ErpSupplierBill" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpSupplierBill']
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
