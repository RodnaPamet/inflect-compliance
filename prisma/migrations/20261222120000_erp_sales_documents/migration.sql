-- CreateEnum
CREATE TYPE "ErpSalesDocumentKind" AS ENUM ('INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE');

-- CreateEnum
CREATE TYPE "ErpSalesDocumentStatus" AS ENUM ('HELD', 'ISSUED', 'VOIDED');

-- CreateEnum
CREATE TYPE "ErpPaymentChannel" AS ENUM ('BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER', 'CASH', 'CARD', 'COURIER_CASH', 'NOT_CLASSIFIED');

-- CreateEnum
CREATE TYPE "ErpFiscalTreatment" AS ENUM ('NO_RECEIPT', 'FISCAL_RECEIPT', 'STORNO_RECEIPT', 'NOT_CLASSIFIED');

-- CreateTable
CREATE TABLE "ErpSalesDocument" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "kind" "ErpSalesDocumentKind" NOT NULL,
    "status" "ErpSalesDocumentStatus" NOT NULL,
    "advance" BOOLEAN NOT NULL DEFAULT false,
    "routedSourceId" TEXT,
    "relatesToDocumentId" TEXT,
    "noteReason" TEXT,
    "seriesPrefix" TEXT,
    "number" INTEGER,
    "documentNumber" TEXT,
    "taxPointDay" DATE NOT NULL,
    "issueDay" DATE NOT NULL,
    "dueDay" DATE,
    "currency" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "sellerJson" JSONB NOT NULL,
    "buyerJson" JSONB NOT NULL,
    "linesJson" JSONB NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "vatMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "vatRegistered" BOOLEAN NOT NULL,
    "paymentChannel" "ErpPaymentChannel" NOT NULL,
    "fiscalTreatment" "ErpFiscalTreatment" NOT NULL,
    "outletRef" TEXT,
    "holdCode" TEXT,
    "contentHash" TEXT NOT NULL,
    "artifactRevision" INTEGER NOT NULL DEFAULT 1,
    "artifactSha256" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "voidCode" TEXT,
    "voidedByUserId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "journalId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSalesDocument_pkey" PRIMARY KEY ("id")
);


-- CreateIndex
CREATE INDEX "ErpSalesDocument_tenantId_bookId_status_issueDay_idx" ON "ErpSalesDocument"("tenantId", "bookId", "status", "issueDay");

-- CreateIndex
CREATE INDEX "ErpSalesDocument_routedSourceId_idx" ON "ErpSalesDocument"("routedSourceId");

-- CreateIndex
CREATE INDEX "ErpSalesDocument_relatesToDocumentId_idx" ON "ErpSalesDocument"("relatesToDocumentId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesDocument_tenantId_commandId_key" ON "ErpSalesDocument"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_routedSourceId_fkey" FOREIGN KEY ("routedSourceId") REFERENCES "ErpRoutedSource"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_relatesToDocumentId_fkey" FOREIGN KEY ("relatesToDocumentId") REFERENCES "ErpSalesDocument"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Numbering and one invoice per source ──────────────────────────────────
-- Invoices and notes share one sequence per book: a number is unique in its
-- book. A routed source revision issues at most one invoice, held or not.
CREATE UNIQUE INDEX "ErpSalesDocument_bookId_number_key" ON "ErpSalesDocument"("bookId", "number") WHERE "number" IS NOT NULL;
CREATE UNIQUE INDEX "ErpSalesDocument_routedSource_invoice_key" ON "ErpSalesDocument"("routedSourceId") WHERE "kind" = 'INVOICE';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_shape"
    CHECK ("currency" ~ '^[A-Z]{3}$'
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "vatMinor" BETWEEN 0 AND 2000000000
       AND "grossMinor" = "netMinor" + "vatMinor"
       AND "grossMinor" >= 1
       AND ("vatRegistered" OR "vatMinor" = 0)
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "artifactRevision" = 1
       AND ("artifactSha256" IS NULL OR "artifactSha256" ~ '^[0-9a-f]{64}$')
       AND "issueDay" >= "taxPointDay" AND "issueDay" <= "taxPointDay" + 5
       AND (("kind" = 'CREDIT_NOTE') = ("dueDay" IS NULL))
       AND ("dueDay" IS NULL OR ("dueDay" >= "issueDay" AND "dueDay" <= "issueDay" + 365))
       AND (("kind" = 'INVOICE') = ("routedSourceId" IS NOT NULL))
       AND (("kind" = 'INVOICE') = ("relatesToDocumentId" IS NULL))
       AND (("kind" = 'INVOICE') = ("noteReason" IS NULL))
       AND ("kind" = 'INVOICE' OR NOT "advance")
       AND (("status" = 'HELD') = ("number" IS NULL))
       AND (("status" = 'HELD') = ("holdCode" IS NOT NULL))
       AND (("status" = 'HELD') = ("issuedAt" IS NULL))
       AND (("number" IS NULL) = ("documentNumber" IS NULL))
       AND ("number" IS NULL OR ("number" >= 1 AND "documentNumber" ~ '^[A-Z0-9]{10}$'))
       AND (("status" = 'VOIDED') = ("voidedAt" IS NOT NULL AND "voidCode" IS NOT NULL))
       AND ("journalId" IS NULL OR "status" = 'ISSUED')
       AND (("fiscalTreatment" = 'NO_RECEIPT') = ("paymentChannel" IN ('BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER')))
       AND ("status" = 'HELD' OR "fiscalTreatment" = 'NO_RECEIPT')
       AND ("outletRef" IS NULL OR char_length("outletRef") BETWEEN 1 AND 60)
       AND "version" >= 1);

-- ─── A sales document: frozen when written, moved once ─────────────────────
-- Content (kind, number, tax point, buyer, lines, totals, channel, hashes)
-- never changes. An ISSUED document may be VOIDED once, keeping its number,
-- and may gain its journal once. A note relates to an ISSUED invoice of the
-- same book, customer and currency. The book and the customer exist in the
-- workspace.
CREATE OR REPLACE FUNCTION erp_sales_document_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: the book is not this workspace''s';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpCustomer" c WHERE c."id" = NEW."customerId" AND c."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: the customer is not this workspace''s';
        END IF;
        IF NEW."status" = 'VOIDED' OR NEW."journalId" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a document is written held or issued';
        END IF;
        IF NEW."routedSourceId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpRoutedSource" s
             WHERE s."id" = NEW."routedSourceId" AND s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId"
               AND s."issuer" = 'NATIVE_ERP' AND s."currency" = NEW."currency") THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: an invoice issues a source routed to ERP in its book';
        END IF;
        IF NEW."relatesToDocumentId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpSalesDocument" o
             WHERE o."id" = NEW."relatesToDocumentId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId"
               AND o."kind" = 'INVOICE' AND o."status" = 'ISSUED'
               AND o."customerId" = NEW."customerId" AND o."currency" = NEW."currency"
               AND o."taxPointDay" <= NEW."taxPointDay") THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a note relates to an issued invoice of the same buyer';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
       OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."advance" IS DISTINCT FROM OLD."advance"
       OR NEW."routedSourceId" IS DISTINCT FROM OLD."routedSourceId"
       OR NEW."relatesToDocumentId" IS DISTINCT FROM OLD."relatesToDocumentId"
       OR NEW."noteReason" IS DISTINCT FROM OLD."noteReason" OR NEW."seriesPrefix" IS DISTINCT FROM OLD."seriesPrefix"
       OR NEW."number" IS DISTINCT FROM OLD."number" OR NEW."documentNumber" IS DISTINCT FROM OLD."documentNumber"
       OR NEW."taxPointDay" IS DISTINCT FROM OLD."taxPointDay" OR NEW."issueDay" IS DISTINCT FROM OLD."issueDay" OR NEW."dueDay" IS DISTINCT FROM OLD."dueDay"
       OR NEW."currency" IS DISTINCT FROM OLD."currency" OR NEW."customerId" IS DISTINCT FROM OLD."customerId"
       OR NEW."sellerJson"::text IS DISTINCT FROM OLD."sellerJson"::text
       OR NEW."buyerJson"::text IS DISTINCT FROM OLD."buyerJson"::text
       OR NEW."linesJson"::text IS DISTINCT FROM OLD."linesJson"::text
       OR NEW."netMinor" IS DISTINCT FROM OLD."netMinor" OR NEW."vatMinor" IS DISTINCT FROM OLD."vatMinor"
       OR NEW."grossMinor" IS DISTINCT FROM OLD."grossMinor" OR NEW."vatRegistered" IS DISTINCT FROM OLD."vatRegistered"
       OR NEW."paymentChannel" IS DISTINCT FROM OLD."paymentChannel"
       OR NEW."fiscalTreatment" IS DISTINCT FROM OLD."fiscalTreatment"
       OR NEW."outletRef" IS DISTINCT FROM OLD."outletRef" OR NEW."holdCode" IS DISTINCT FROM OLD."holdCode"
       OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash" OR NEW."artifactRevision" IS DISTINCT FROM OLD."artifactRevision"
       OR NEW."artifactSha256" IS DISTINCT FROM OLD."artifactSha256"
       OR NEW."commandId" IS DISTINCT FROM OLD."commandId" OR NEW."commandHash" IS DISTINCT FROM OLD."commandHash"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" OR NEW."issuedAt" IS DISTINCT FROM OLD."issuedAt"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: an issued document never changes';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a change moves the version by one';
    END IF;
    IF OLD."status" <> 'ISSUED' THEN
        RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: only an issued document moves';
    END IF;
    IF NEW."status" = 'VOIDED' THEN
        IF OLD."journalId" IS NOT NULL OR NEW."journalId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a posted document is corrected by a note, never voided';
        END IF;
        IF EXISTS (SELECT 1 FROM "ErpSalesDocument" n WHERE n."relatesToDocumentId" = OLD."id" AND n."status" <> 'HELD') THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: an invoice with notes is never voided';
        END IF;
    ELSIF NEW."status" = 'ISSUED' THEN
        IF OLD."journalId" IS NOT NULL OR NEW."journalId" IS NULL OR NEW."voidCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: an issued document gains its journal once';
        END IF;
    ELSE
        RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: an issued document is voided or posted';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_sales_document_guard ON "ErpSalesDocument";
CREATE TRIGGER erp_sales_document_guard BEFORE INSERT OR UPDATE ON "ErpSalesDocument"
    FOR EACH ROW EXECUTE FUNCTION erp_sales_document_guard();

-- Statutory records: the application deletes none. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpSalesDocument" TO app_user;
        REVOKE DELETE ON "ErpSalesDocument" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpSalesDocument']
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
