-- Infleqt Audit 6c: an import can be cancelled while it runs.
--
-- The run that was at work finds out within seconds. Until then the cancelled
-- dataset keeps that run's lease, or another import would start beside it: one
-- runs at a time. Two rules admit that: which state may hold a lease, and what a
-- cancelled dataset may still change. Everything else of the function is as
-- 20270312100000 left it.

ALTER TABLE "AuditDataset"
    DROP CONSTRAINT "AuditDataset_lease_shape",
    ADD CONSTRAINT "AuditDataset_lease_shape"
        CHECK (("leaseHolder" IS NULL) = ("leaseExpiresAt" IS NULL)
           AND ("status" IN ('QUEUED', 'CHECKING', 'LOADING', 'COMPLETE', 'CANCELLED', 'DELETED') OR "leaseHolder" IS NULL));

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
        -- One cancelled while it was imported, or deleted while it was summarised, holds
        -- its turn until that run has stopped.
        WHEN 'CANCELLED>CANCELLED' THEN lease || ARRAY['rowsClearedAt']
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
