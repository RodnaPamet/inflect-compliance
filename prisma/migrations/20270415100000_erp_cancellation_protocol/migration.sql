-- The cancellation protocol of a voided sales document (ЗДДС чл. 116 ал. 4).
-- Both columns are nullable and mean "no protocol" on the rows that exist, so
-- a build from before this one reads and writes them as it did.
SET lock_timeout = '5s';

ALTER TABLE "ErpSalesDocument" ADD COLUMN "cancelProtocolDay" DATE, ADD COLUMN "replacedByDocumentId" TEXT;
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_cancel_protocol_shape"
    CHECK (("cancelProtocolDay" IS NULL AND "replacedByDocumentId" IS NULL)
        OR ("cancelProtocolDay" IS NOT NULL AND "status" = 'VOIDED')) NOT VALID;
ALTER TABLE "ErpSalesDocument" VALIDATE CONSTRAINT "ErpSalesDocument_cancel_protocol_shape";
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_tenantId_replacedByDocumentId_fkey"
    FOREIGN KEY ("tenantId", "replacedByDocumentId") REFERENCES "ErpSalesDocument"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
CREATE INDEX "ErpSalesDocument_replacedByDocumentId_idx" ON "ErpSalesDocument"("replacedByDocumentId");

-- The guard as it was, with one more move: a VOIDED document gains its
-- protocol. Everything frozen before stays frozen.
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
        IF NEW."status" = 'VOIDED' OR NEW."journalId" IS NOT NULL OR NEW."version" <> 1
           OR NEW."cancelProtocolDay" IS NOT NULL THEN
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
    IF OLD."status" = 'VOIDED' THEN
        -- A voided document gains its cancellation protocol, or names another
        -- document in its place; the void itself stands as it was.
        IF NEW."status" <> 'VOIDED' OR NEW."cancelProtocolDay" IS NULL OR NEW."journalId" IS NOT NULL
           OR NEW."voidCode" IS DISTINCT FROM OLD."voidCode" OR NEW."voidedByUserId" IS DISTINCT FROM OLD."voidedByUserId"
           OR NEW."voidedAt" IS DISTINCT FROM OLD."voidedAt" THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a voided document only gains its protocol';
        END IF;
        IF NEW."replacedByDocumentId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpSalesDocument" o
             WHERE o."id" = NEW."replacedByDocumentId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId"
               AND o."kind" = NEW."kind" AND o."status" = 'ISSUED' AND o."number" > NEW."number") THEN
            RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: a later issued document of the same kind replaces a voided one';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."cancelProtocolDay" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_SALES_DOCUMENT_FIXED: only a voided document has a cancellation protocol';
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

RESET lock_timeout;
