-- Infleqt Audit 6d: summaries of imported client data, and removing the lines of
-- a completed audit's dataset while its summaries stay.
--
-- Additive: three new tables, four columns, and rules that admit more than
-- before. The build before it runs unchanged on it.

-- AlterTable
ALTER TABLE "AuditDataset" ADD COLUMN     "linesRemovedAt" TIMESTAMP(3),
ADD COLUMN     "linesRemovedByUserId" TEXT,
ADD COLUMN     "summaryCutOffs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "summaryTries" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "AuditDatasetItem" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "quantity" DECIMAL(30,6),
    "quantityRows" INTEGER,
    "value" DECIMAL(30,6),
    "valueRows" INTEGER,
    "costValue" DECIMAL(30,6),
    "costRows" INTEGER,
    "quantityIn" DECIMAL(30,6),
    "quantityOut" DECIMAL(30,6),
    "valueIn" DECIMAL(30,6),
    "valueOut" DECIMAL(30,6),
    "openingRows" INTEGER,
    "openingQuantity" DECIMAL(30,6),
    "openingValue" DECIMAL(30,6),
    "openingValueRows" INTEGER,
    "transferRows" INTEGER,
    "transferQuantity" DECIMAL(30,6),
    "transferValue" DECIMAL(30,6),
    "transferValueRows" INTEGER,
    "firstOn" DATE,
    "lastOn" DATE,
    "lastInOn" DATE,
    "lastOutOn" DATE,
    "lastMovementOn" DATE,
    "lastMovementRows" INTEGER,
    "latestUnitValue" DECIMAL(30,6),
    "latestUnitValueOn" DATE,
    "unitValueLow" DECIMAL(30,6),
    "unitValueHigh" DECIMAL(30,6),
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "nameVariants" INTEGER NOT NULL,
    "groupVariants" INTEGER NOT NULL,
    "unitVariants" INTEGER NOT NULL,

    CONSTRAINT "AuditDatasetItem_pkey" PRIMARY KEY ("tenantId","datasetId","itemCode")
);

-- CreateTable
CREATE TABLE "AuditDatasetItemMonth" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "monthOn" DATE NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "quantity" DECIMAL(30,6),
    "quantityRows" INTEGER,
    "value" DECIMAL(30,6),
    "valueRows" INTEGER,
    "costValue" DECIMAL(30,6),
    "costRows" INTEGER,
    "quantityIn" DECIMAL(30,6),
    "quantityOut" DECIMAL(30,6),
    "valueIn" DECIMAL(30,6),
    "valueOut" DECIMAL(30,6),
    "openingRows" INTEGER,
    "openingQuantity" DECIMAL(30,6),
    "openingValue" DECIMAL(30,6),
    "openingValueRows" INTEGER,
    "transferRows" INTEGER,
    "transferQuantity" DECIMAL(30,6),
    "transferValue" DECIMAL(30,6),
    "transferValueRows" INTEGER,
    "firstOn" DATE,
    "lastOn" DATE,
    "lastInOn" DATE,
    "lastOutOn" DATE,
    "latestUnitValue" DECIMAL(30,6),
    "latestUnitValueOn" DATE,

    CONSTRAINT "AuditDatasetItemMonth_pkey" PRIMARY KEY ("tenantId","datasetId","itemCode","monthOn")
);

-- CreateTable
CREATE TABLE "AuditDatasetGroupMonth" (
    "tenantId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "productGroup" TEXT NOT NULL,
    "monthOn" DATE NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "value" DECIMAL(30,6),
    "valueRows" INTEGER,
    "costValue" DECIMAL(30,6),
    "costRows" INTEGER,
    "valueIn" DECIMAL(30,6),
    "valueOut" DECIMAL(30,6),
    "openingRows" INTEGER,
    "openingValue" DECIMAL(30,6),
    "openingValueRows" INTEGER,
    "transferRows" INTEGER,
    "transferValue" DECIMAL(30,6),
    "transferValueRows" INTEGER,

    CONSTRAINT "AuditDatasetGroupMonth_pkey" PRIMARY KEY ("tenantId","datasetId","productGroup","monthOn")
);

-- AddForeignKey
ALTER TABLE "AuditDatasetItem" ADD CONSTRAINT "AuditDatasetItem_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetItemMonth" ADD CONSTRAINT "AuditDatasetItemMonth_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDatasetGroupMonth" ADD CONSTRAINT "AuditDatasetGroupMonth_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What a dataset may say of its summaries ───────────────────────────────

ALTER TABLE "AuditDataset"
    DROP CONSTRAINT "AuditDataset_lease_shape",
    DROP CONSTRAINT "AuditDataset_rows_cleared_shape",
    -- A run that summarises holds a complete dataset, also when it is deleted meanwhile.
    ADD CONSTRAINT "AuditDataset_lease_shape"
        CHECK (("leaseHolder" IS NULL) = ("leaseExpiresAt" IS NULL)
           AND ("status" IN ('QUEUED', 'CHECKING', 'LOADING', 'COMPLETE', 'DELETED') OR "leaseHolder" IS NULL)),
    ADD CONSTRAINT "AuditDataset_rows_cleared_shape"
        CHECK ("rowsClearedAt" IS NULL OR "status" IN ('REFUSED', 'FAILED', 'CANCELLED', 'DELETED')
           OR ("status" = 'COMPLETE' AND "linesRemovedAt" IS NOT NULL)),
    ADD CONSTRAINT "AuditDataset_summary_shape"
        CHECK ("summaryTries" >= 0 AND "summaryCutOffs" >= 0
           AND (COALESCE("summaryStatus", '') IN ('READY', 'PARTIAL')) = ("summarisedAt" IS NOT NULL)
           AND (COALESCE("summaryStatus", '') IN ('PARTIAL', 'FAILED')) = ("summaryFailure" IS NOT NULL)),
    -- Lines are removed only where there is a summary to stay.
    ADD CONSTRAINT "AuditDataset_lines_removed_shape"
        CHECK (("linesRemovedAt" IS NULL) = ("linesRemovedByUserId" IS NULL)
           AND ("linesRemovedAt" IS NULL OR COALESCE("summaryStatus", '') IN ('READY', 'PARTIAL')));

-- As in `20270228110000_audit_datasets`, but for COMPLETE>COMPLETE and DELETED>DELETED.
CREATE OR REPLACE FUNCTION audit_dataset_one_way() RETURNS trigger AS $$
DECLARE
    lease CONSTANT text[] := ARRAY['leaseHolder', 'leaseExpiresAt', 'nextTryAt', 'updatedAt'];
    turn CONSTANT text[] := lease || ARRAY['restarts'];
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
        -- READY and PARTIAL are final, and only then may the lines be removed; only
        -- then may they be gone.
        WHEN 'COMPLETE>COMPLETE' THEN lease || CASE
            WHEN OLD."summaryStatus" NOT IN ('READY', 'PARTIAL') THEN ARRAY['summaryStatus', 'summaryFailure', 'summarisedAt', 'summaryTries', 'summaryCutOffs']
            WHEN OLD."linesRemovedAt" IS NULL THEN ARRAY['linesRemovedAt', 'linesRemovedByUserId']
            ELSE ARRAY['rowsClearedAt'] END
        WHEN 'COMPLETE>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'REFUSED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'FAILED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'CANCELLED>DELETED' THEN ARRAY['status', 'deletedAt', 'deletedByUserId', 'updatedAt']
        WHEN 'REFUSED>REFUSED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        WHEN 'FAILED>FAILED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        WHEN 'CANCELLED>CANCELLED' THEN ARRAY['rowsClearedAt', 'updatedAt']
        -- One deleted while it was summarised holds its turn until that run has stopped.
        WHEN 'DELETED>DELETED' THEN lease || ARRAY['rowsClearedAt']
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

-- ─── The summaries' own rules ──────────────────────────────────────────────

-- Summed up only while their dataset waits for it. No lock on the dataset: a
-- summary runs for minutes, and a person who deletes the dataset would wait for
-- it. The run's own last update asks for both states again, or takes everything back.
CREATE OR REPLACE FUNCTION audit_dataset_summary_open() RETURNS trigger AS $$
DECLARE
    target record;
BEGIN
    FOR target IN SELECT DISTINCT "tenantId", "datasetId" FROM added LOOP
        PERFORM 1 FROM "AuditDataset"
          WHERE "tenantId" = target."tenantId" AND "id" = target."datasetId"
            AND "status" = 'COMPLETE' AND "summaryStatus" = 'PENDING';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'AUDIT_DATASET_NOT_OPEN: a summary is added only to a complete dataset that waits for one'
                USING ERRCODE = 'P0001';
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditDatasetItem', 'AuditDatasetItemMonth', 'AuditDatasetGroupMonth'] LOOP
        EXECUTE format('CREATE TRIGGER audit_dataset_summary_open AFTER INSERT ON %I REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_summary_open()', t);
        EXECUTE format('CREATE TRIGGER audit_dataset_rows_fixed BEFORE UPDATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION audit_dataset_rows_fixed()', t);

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
