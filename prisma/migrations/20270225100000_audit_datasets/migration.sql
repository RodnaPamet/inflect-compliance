-- Infleqt Audit 6a: the client data an audit firm imports. One "AuditDataset" per
-- import, its lines in a table per kind, the lines it refused, and the mappings
-- that worked. Nothing writes them yet: the import is the next release.
--
-- ADDITIVE. Eight new tables, and one unique index on
-- "AuditEvidenceRequestClientItem" ("id" is already its key, so no row can break
-- it; the table is small). The build before this one goes on as it does.
--
-- COMPLETE OR IT DOES NOT EXIST. The database holds its half of that: a dataset
-- moves only along its states, its lines are added only while it loads, they
-- never change, and COMPLETE needs the count and the running hash of the lines
-- stored to equal the check's. Those are what the import WROTE of itself. That
-- the lines are really there is the seal's half: it adds up the table under the
-- dataset's lock. No CHECK judges a value: the error would print the client's
-- line.

-- CreateTable
CREATE TABLE "AuditDataset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "sourceItemId" TEXT NOT NULL,
    "datasetKind" TEXT NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "sourceFileName" TEXT NOT NULL,
    "sourceFileBytes" DOUBLE PRECISION NOT NULL,
    "sourceFileSha256" TEXT NOT NULL,
    "sourceFileKind" TEXT NOT NULL,
    "sheetName" TEXT,
    "readingJson" JSONB NOT NULL,
    "mappingJson" JSONB NOT NULL,
    "presentColumns" TEXT[],
    "blankCells" JSONB,
    "roundedCells" JSONB,
    "fileRows" INTEGER NOT NULL DEFAULT 0,
    "leftOutAbove" INTEGER NOT NULL DEFAULT 0,
    "leftOutBelow" INTEGER NOT NULL DEFAULT 0,
    "leftOutOfPeriod" INTEGER NOT NULL DEFAULT 0,
    "currency" CHAR(3),
    "vatBasis" TEXT,
    "periodStart" DATE,
    "periodEnd" DATE NOT NULL,
    "rowsChecked" INTEGER NOT NULL DEFAULT 0,
    "rowsTotal" INTEGER NOT NULL DEFAULT 0,
    "rowsStored" INTEGER NOT NULL DEFAULT 0,
    "refusedRows" INTEGER NOT NULL DEFAULT 0,
    "chainHash" TEXT,
    "checkedHash" TEXT,
    "contentHash" TEXT,
    "firstOn" DATE,
    "lastOn" DATE,
    "quantityTotal" DECIMAL(30,6),
    "amountTotal" DECIMAL(30,6),
    "costAmountTotal" DECIMAL(30,6),
    "valueTotal" DECIMAL(30,6),
    "costValueTotal" DECIMAL(30,6),
    "valueDerivedRows" INTEGER NOT NULL DEFAULT 0,
    "valueMissingRows" INTEGER NOT NULL DEFAULT 0,
    "costDerivedRows" INTEGER NOT NULL DEFAULT 0,
    "costMissingRows" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "failureCode" TEXT,
    "leaseHolder" TEXT,
    "leaseExpiresAt" TIMESTAMPTZ(3),
    "nextTryAt" TIMESTAMPTZ(3),
    "restarts" INTEGER NOT NULL DEFAULT 0,
    "summaryStatus" TEXT,
    "summaryFailure" TEXT,
    "summarisedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "cancelledByUserId" TEXT,
    "deletedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "sealedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "rowsClearedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditDataset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditDatasetStockRow" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemCode" TEXT NOT NULL,
    "quantity" DECIMAL(21,6) NOT NULL,
    "unitCost" DECIMAL(21,6),
    "amount" DECIMAL(21,6),
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "warehouse" TEXT,
    "lastMovementOn" DATE,

    CONSTRAINT "AuditDatasetStockRow_pkey" PRIMARY KEY ("tenantId","datasetId","lineNo")
);

-- CreateTable
CREATE TABLE "AuditDatasetMovementRow" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemCode" TEXT NOT NULL,
    "onDate" DATE NOT NULL,
    "flow" TEXT NOT NULL,
    "quantity" DECIMAL(21,6) NOT NULL,
    "unitCost" DECIMAL(21,6),
    "amount" DECIMAL(21,6),
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "warehouse" TEXT,
    "docNo" TEXT,
    "movementType" TEXT,

    CONSTRAINT "AuditDatasetMovementRow_pkey" PRIMARY KEY ("tenantId","datasetId","lineNo")
);

-- CreateTable
CREATE TABLE "AuditDatasetSalesRow" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemCode" TEXT NOT NULL,
    "onDate" DATE NOT NULL,
    "quantity" DECIMAL(21,6) NOT NULL,
    "unitCost" DECIMAL(21,6),
    "unitPrice" DECIMAL(21,6),
    "amount" DECIMAL(21,6),
    "costAmount" DECIMAL(21,6),
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "docNo" TEXT,

    CONSTRAINT "AuditDatasetSalesRow_pkey" PRIMARY KEY ("tenantId","datasetId","lineNo")
);

-- CreateTable
CREATE TABLE "AuditDatasetCostRow" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemCode" TEXT NOT NULL,
    "onDate" DATE NOT NULL,
    "quantity" DECIMAL(21,6),
    "unitCost" DECIMAL(21,6),
    "amount" DECIMAL(21,6),
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "docNo" TEXT,

    CONSTRAINT "AuditDatasetCostRow_pkey" PRIMARY KEY ("tenantId","datasetId","lineNo")
);

-- CreateTable
CREATE TABLE "AuditDatasetPriceRow" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemCode" TEXT NOT NULL,
    "validFrom" DATE,
    "unitPrice" DECIMAL(21,6) NOT NULL,
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,

    CONSTRAINT "AuditDatasetPriceRow_pkey" PRIMARY KEY ("tenantId","datasetId","lineNo")
);

-- CreateTable
CREATE TABLE "AuditDatasetRefusal" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "columnNo" INTEGER,
    "fieldKey" TEXT,
    "refusalCode" TEXT NOT NULL,
    "cellText" TEXT,

    CONSTRAINT "AuditDatasetRefusal_pkey" PRIMARY KEY ("tenantId","datasetId","ordinal")
);

-- CreateTable
CREATE TABLE "AuditDatasetMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "datasetKind" TEXT NOT NULL,
    "headerKey" TEXT NOT NULL,
    "headers" TEXT[],
    "readingJson" JSONB NOT NULL,
    "mappingJson" JSONB NOT NULL,
    "currency" CHAR(3),
    "vatBasis" TEXT,
    "savedByUserId" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditDatasetMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditDataset_tenantId_auditId_createdAt_idx" ON "AuditDataset"("tenantId", "auditId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditDataset_tenantId_status_idx" ON "AuditDataset"("tenantId", "status");

-- CreateIndex
CREATE INDEX "AuditDataset_status_leaseExpiresAt_idx" ON "AuditDataset"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "AuditDataset_tenantId_requestId_idx" ON "AuditDataset"("tenantId", "requestId");

-- CreateIndex
CREATE INDEX "AuditDataset_tenantId_sourceItemId_idx" ON "AuditDataset"("tenantId", "sourceItemId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditDataset_tenantId_id_key" ON "AuditDataset"("tenantId", "id");

-- CreateIndex
CREATE INDEX "AuditDatasetStockRow_tenantId_datasetId_itemCode_idx" ON "AuditDatasetStockRow"("tenantId", "datasetId", "itemCode");

-- CreateIndex
CREATE INDEX "AuditDatasetMovementRow_tenantId_datasetId_itemCode_idx" ON "AuditDatasetMovementRow"("tenantId", "datasetId", "itemCode");

-- CreateIndex
CREATE INDEX "AuditDatasetMovementRow_tenantId_datasetId_onDate_idx" ON "AuditDatasetMovementRow"("tenantId", "datasetId", "onDate");

-- CreateIndex
CREATE INDEX "AuditDatasetSalesRow_tenantId_datasetId_itemCode_idx" ON "AuditDatasetSalesRow"("tenantId", "datasetId", "itemCode");

-- CreateIndex
CREATE INDEX "AuditDatasetSalesRow_tenantId_datasetId_onDate_idx" ON "AuditDatasetSalesRow"("tenantId", "datasetId", "onDate");

-- CreateIndex
CREATE INDEX "AuditDatasetCostRow_tenantId_datasetId_itemCode_idx" ON "AuditDatasetCostRow"("tenantId", "datasetId", "itemCode");

-- CreateIndex
CREATE INDEX "AuditDatasetCostRow_tenantId_datasetId_onDate_idx" ON "AuditDatasetCostRow"("tenantId", "datasetId", "onDate");

-- CreateIndex
CREATE INDEX "AuditDatasetPriceRow_tenantId_datasetId_itemCode_idx" ON "AuditDatasetPriceRow"("tenantId", "datasetId", "itemCode");

-- CreateIndex
CREATE UNIQUE INDEX "AuditDatasetMapping_tenantId_datasetKind_headerKey_key" ON "AuditDatasetMapping"("tenantId", "datasetKind", "headerKey");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvidenceRequestClientItem_id_tenantId_key" ON "AuditEvidenceRequestClientItem"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "AuditDataset" ADD CONSTRAINT "AuditDataset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDataset" ADD CONSTRAINT "AuditDataset_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDataset" ADD CONSTRAINT "AuditDataset_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "AuditEvidenceRequest"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDataset" ADD CONSTRAINT "AuditDataset_sourceItemId_tenantId_fkey" FOREIGN KEY ("sourceItemId", "tenantId") REFERENCES "AuditEvidenceRequestClientItem"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetStockRow" ADD CONSTRAINT "AuditDatasetStockRow_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetMovementRow" ADD CONSTRAINT "AuditDatasetMovementRow_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetSalesRow" ADD CONSTRAINT "AuditDatasetSalesRow_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetCostRow" ADD CONSTRAINT "AuditDatasetCostRow_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetPriceRow" ADD CONSTRAINT "AuditDatasetPriceRow_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetRefusal" ADD CONSTRAINT "AuditDatasetRefusal_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetMapping" ADD CONSTRAINT "AuditDatasetMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── What an import may say of itself ──────────────────────────────────────

-- Two imports of the same data into one audit: the second seal fails here.
CREATE UNIQUE INDEX "AuditDataset_one_complete_per_content" ON "AuditDataset"("tenantId", "auditId", "datasetKind", "contentHash")
    WHERE "status" = 'COMPLETE';

ALTER TABLE "AuditDataset"
    ADD CONSTRAINT "AuditDataset_kind_known"
        CHECK ("datasetKind" IN ('STOCK_LIST', 'STOCK_MOVEMENTS', 'SALES_LINES', 'PURCHASE_COSTS', 'PRICE_LIST')),
    ADD CONSTRAINT "AuditDataset_status_known"
        CHECK ("status" IN ('QUEUED', 'CHECKING', 'LOADING', 'COMPLETE', 'REFUSED', 'FAILED', 'CANCELLED', 'DELETED')),
    ADD CONSTRAINT "AuditDataset_file_shape"
        CHECK ("sourceFileKind" IN ('csv', 'xlsx') AND "sourceFileBytes" >= 0 AND "sourceFileSha256" ~ '^[0-9a-f]{64}$'
           AND length(btrim("label")) > 0 AND ("sheetName" IS NULL OR "sourceFileKind" = 'xlsx')),
    ADD CONSTRAINT "AuditDataset_columns_present"
        CHECK (COALESCE(cardinality("presentColumns"), 0) > 0),
    -- One stated currency exactly when there is money in it.
    ADD CONSTRAINT "AuditDataset_currency_with_money"
        CHECK (("currency" IS NOT NULL) = (COALESCE("presentColumns", '{}') && ARRAY['unitCost', 'unitPrice', 'amount', 'costAmount'])
           AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$')),
    ADD CONSTRAINT "AuditDataset_vat_basis_stated"
        CHECK (("vatBasis" IS NOT NULL) = ("datasetKind" IN ('SALES_LINES', 'PRICE_LIST'))
           AND ("vatBasis" IS NULL OR "vatBasis" IN ('EXCLUDED', 'INCLUDED'))),
    -- A stock list and a price list show one day; the others, a period.
    ADD CONSTRAINT "AuditDataset_period_shape"
        CHECK (("periodStart" IS NULL) = ("datasetKind" IN ('STOCK_LIST', 'PRICE_LIST'))
           AND ("periodStart" IS NULL OR "periodStart" <= "periodEnd")),
    ADD CONSTRAINT "AuditDataset_counts"
        CHECK ("fileRows" >= 0 AND "leftOutAbove" >= 0 AND "leftOutBelow" >= 0 AND "leftOutOfPeriod" >= 0
           AND "rowsChecked" >= 0 AND "rowsStored" >= 0 AND "rowsStored" <= "rowsTotal" AND "refusedRows" >= 0 AND "restarts" >= 0
           AND ("status" NOT IN ('LOADING', 'COMPLETE')
                OR "fileRows" = "rowsTotal" + "leftOutAbove" + "leftOutBelow" + "leftOutOfPeriod")),
    -- Zero lines is never complete, and neither is one that does not add up.
    -- Every compared column is also asked for: a CHECK admits a NULL.
    ADD CONSTRAINT "AuditDataset_complete_is_whole"
        CHECK ("status" <> 'COMPLETE'
           OR ("rowsStored" > 0 AND "rowsStored" = "rowsTotal" AND "refusedRows" = 0
               AND "contentHash" IS NOT NULL AND "checkedHash" IS NOT NULL AND "contentHash" = "checkedHash"
               AND "chainHash" IS NOT NULL AND "chainHash" = "contentHash"
               AND "sealedAt" IS NOT NULL AND "summaryStatus" IS NOT NULL)),
    ADD CONSTRAINT "AuditDataset_summary_status_known"
        CHECK ("summaryStatus" IS NULL
           OR ("status" IN ('COMPLETE', 'DELETED') AND "summaryStatus" IN ('PENDING', 'READY', 'PARTIAL', 'FAILED'))),
    ADD CONSTRAINT "AuditDataset_ended_shape"
        CHECK (("status" IN ('QUEUED', 'CHECKING', 'LOADING')) = ("endedAt" IS NULL)
           AND ("status" NOT IN ('REFUSED', 'FAILED') OR "failureCode" IS NOT NULL)
           AND ("status" <> 'CANCELLED' OR "cancelledByUserId" IS NOT NULL)
           AND ("status" = 'DELETED') = ("deletedAt" IS NOT NULL)
           AND ("status" = 'DELETED') = ("deletedByUserId" IS NOT NULL)),
    ADD CONSTRAINT "AuditDataset_lease_shape"
        CHECK (("leaseHolder" IS NULL) = ("leaseExpiresAt" IS NULL)
           AND ("status" IN ('QUEUED', 'CHECKING', 'LOADING') OR "leaseHolder" IS NULL)),
    -- Lines are gone only from an import that ended without completing, or was deleted.
    ADD CONSTRAINT "AuditDataset_rows_cleared_shape"
        CHECK ("rowsClearedAt" IS NULL OR "status" IN ('REFUSED', 'FAILED', 'CANCELLED', 'DELETED'));

ALTER TABLE "AuditDatasetMapping"
    ADD CONSTRAINT "AuditDatasetMapping_kind_known"
        CHECK ("datasetKind" IN ('STOCK_LIST', 'STOCK_MOVEMENTS', 'SALES_LINES', 'PURCHASE_COSTS', 'PRICE_LIST'));

-- ─── The moves of a dataset ────────────────────────────────────────────────

-- A dataset is born QUEUED with what was declared and nothing else; a column added
-- later is refused too, until it is listed. It moves only as listed, and each move
-- names the columns it may change; anything else is frozen. So what was declared
-- never changes, the check's figures are written once, and COMPLETE is final. The
-- messages name states only, never a value.
CREATE OR REPLACE FUNCTION audit_dataset_one_way() RETURNS trigger AS $$
DECLARE
    turn CONSTANT text[] := ARRAY['leaseHolder', 'leaseExpiresAt', 'nextTryAt', 'restarts', 'updatedAt'];
    ends CONSTANT text[] := turn || ARRAY['status', 'endedAt', 'failureCode'];
    declared CONSTANT text[] := ARRAY[
        'id', 'tenantId', 'auditId', 'requestId', 'sourceItemId', 'datasetKind', 'label', 'status',
        'sourceFileName', 'sourceFileBytes', 'sourceFileSha256', 'sourceFileKind', 'sheetName', 'readingJson', 'mappingJson',
        'presentColumns', 'currency', 'vatBasis', 'periodStart', 'periodEnd', 'createdByUserId', 'createdAt', 'updatedAt'];
    may text[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'QUEUED'
           OR EXISTS (SELECT 1 FROM jsonb_each(to_jsonb(NEW) - declared) WHERE "value" NOT IN ('null', '0', '[]')) THEN
            RAISE EXCEPTION 'AUDIT_DATASET_BORN_QUEUED: a dataset starts queued and empty' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
    END IF;

    may := CASE OLD."status" || '>' || NEW."status"
        WHEN 'QUEUED>QUEUED' THEN turn
        WHEN 'QUEUED>CHECKING' THEN turn || ARRAY['status', 'startedAt']
        WHEN 'CHECKING>CHECKING' THEN turn || ARRAY['rowsChecked']
        WHEN 'CHECKING>LOADING' THEN turn || ARRAY[
            'status', 'rowsChecked', 'fileRows', 'leftOutAbove', 'leftOutBelow', 'leftOutOfPeriod', 'rowsTotal',
            'checkedHash', 'blankCells', 'roundedCells', 'firstOn', 'lastOn',
            'quantityTotal', 'amountTotal', 'costAmountTotal', 'valueTotal', 'costValueTotal',
            'valueDerivedRows', 'valueMissingRows', 'costDerivedRows', 'costMissingRows', 'warnings']
        WHEN 'LOADING>LOADING' THEN turn || ARRAY['rowsStored', 'chainHash']
        WHEN 'LOADING>COMPLETE' THEN turn || ARRAY['status', 'endedAt', 'sealedAt', 'contentHash', 'summaryStatus', 'warnings']
        WHEN 'CHECKING>REFUSED' THEN ends || ARRAY[
            'rowsChecked', 'fileRows', 'leftOutAbove', 'leftOutBelow', 'leftOutOfPeriod', 'refusedRows']
        WHEN 'CHECKING>FAILED' THEN ends
        WHEN 'LOADING>FAILED' THEN ends
        WHEN 'QUEUED>CANCELLED' THEN ends || ARRAY['cancelledByUserId']
        WHEN 'CHECKING>CANCELLED' THEN ends || ARRAY['cancelledByUserId']
        WHEN 'LOADING>CANCELLED' THEN ends || ARRAY['cancelledByUserId']
        WHEN 'COMPLETE>COMPLETE' THEN ARRAY['summaryStatus', 'summaryFailure', 'summarisedAt', 'updatedAt']
        WHEN 'COMPLETE>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'REFUSED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'FAILED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'CANCELLED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'REFUSED>REFUSED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        WHEN 'FAILED>FAILED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        WHEN 'CANCELLED>CANCELLED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        WHEN 'DELETED>DELETED' THEN ARRAY['rowsClearedAt', 'updatedAt']
    END;
    IF may IS NULL THEN
        RAISE EXCEPTION 'AUDIT_DATASET_MOVE_REFUSED: a dataset does not go from % to %', OLD."status", NEW."status"
            USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - may) IS DISTINCT FROM (to_jsonb(OLD) - may) THEN
        RAISE EXCEPTION 'AUDIT_DATASET_FROZEN: what a dataset declared or established never changes (% to %)', OLD."status", NEW."status"
            USING ERRCODE = 'P0001';
    END IF;
    -- The cursor only goes forward, and its hash moves with it.
    IF NEW."rowsStored" < OLD."rowsStored"
       OR (NEW."rowsStored" = OLD."rowsStored") <> (NEW."chainHash" IS NOT DISTINCT FROM OLD."chainHash")
       OR (OLD."rowsClearedAt" IS NOT NULL AND NEW."rowsClearedAt" IS DISTINCT FROM OLD."rowsClearedAt") THEN
        RAISE EXCEPTION 'AUDIT_DATASET_FROZEN: a dataset''s progress goes one way' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_dataset_one_way
    BEFORE INSERT OR UPDATE ON "AuditDataset"
    FOR EACH ROW EXECUTE FUNCTION audit_dataset_one_way();

-- ─── The lines ─────────────────────────────────────────────────────────────

-- Lines are added only to a dataset that is loading, and of their own kind (the
-- argument). Once a STATEMENT, over the rows it added: per row it would cost
-- millions of reads. The lock keeps the dataset from ending under the insert.
CREATE OR REPLACE FUNCTION audit_dataset_rows_open() RETURNS trigger AS $$
DECLARE
    target record;
BEGIN
    FOR target IN SELECT DISTINCT "tenantId", "datasetId" FROM added LOOP
        PERFORM 1 FROM "AuditDataset"
          WHERE "tenantId" = target."tenantId" AND "id" = target."datasetId"
            AND "status" = 'LOADING' AND "datasetKind" = TG_ARGV[0]
          FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'AUDIT_DATASET_NOT_OPEN: lines are added only while their dataset is loading, and only to one of their kind'
                USING ERRCODE = 'P0001';
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- What was refused is listed once, while the file is being checked.
CREATE OR REPLACE FUNCTION audit_dataset_refusals_open() RETURNS trigger AS $$
DECLARE
    target record;
BEGIN
    FOR target IN SELECT DISTINCT "tenantId", "datasetId" FROM added LOOP
        PERFORM 1 FROM "AuditDataset"
          WHERE "tenantId" = target."tenantId" AND "id" = target."datasetId" AND "status" = 'CHECKING'
          FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'AUDIT_DATASET_NOT_OPEN: refused lines are listed only while their dataset is being checked'
                USING ERRCODE = 'P0001';
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- A line never changes, whoever asks: the owning role is refused too.
CREATE OR REPLACE FUNCTION audit_dataset_rows_fixed() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'AUDIT_DATASET_ROWS_FIXED: a line of a dataset never changes' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_dataset_rows_open AFTER INSERT ON "AuditDatasetStockRow"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_open('STOCK_LIST');
CREATE TRIGGER audit_dataset_rows_open AFTER INSERT ON "AuditDatasetMovementRow"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_open('STOCK_MOVEMENTS');
CREATE TRIGGER audit_dataset_rows_open AFTER INSERT ON "AuditDatasetSalesRow"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_open('SALES_LINES');
CREATE TRIGGER audit_dataset_rows_open AFTER INSERT ON "AuditDatasetCostRow"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_open('PURCHASE_COSTS');
CREATE TRIGGER audit_dataset_rows_open AFTER INSERT ON "AuditDatasetPriceRow"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_open('PRICE_LIST');
CREATE TRIGGER audit_dataset_refusals_open AFTER INSERT ON "AuditDatasetRefusal"
    REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_refusals_open();

CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetStockRow"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();
CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetMovementRow"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();
CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetSalesRow"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();
CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetCostRow"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();
CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetPriceRow"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();
CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON "AuditDatasetRefusal"
    FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed();

-- No DELETE trigger, on purpose: it would cost time on every purge. app_user holds
-- no DELETE; the clean-up, the audit's cascade and the tenant purge run as the
-- owning role.

-- ─── Row security and grants ───────────────────────────────────────────────

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditDataset', 'AuditDatasetStockRow', 'AuditDatasetMovementRow', 'AuditDatasetSalesRow',
                             'AuditDatasetCostRow', 'AuditDatasetPriceRow', 'AuditDatasetRefusal', 'AuditDatasetMapping'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        -- The default privileges grant everything, so it is taken back by name.
        EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END LOOP;
END $$;

GRANT UPDATE ON "AuditDataset" TO app_user;
GRANT UPDATE, DELETE ON "AuditDatasetMapping" TO app_user;
