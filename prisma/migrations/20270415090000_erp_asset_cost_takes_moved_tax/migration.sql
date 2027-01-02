-- A fixed asset's cost includes the VAT that may not be deducted (СС 16 т. 4:
-- "невъзстановимите данъци"). What is capitalised from one supplier bill is
-- therefore held to what the bill put on its cost account: its posting, and
-- the tax an `ERP_BILL_TAX` entry moved there since, instead of its net
-- amount. For a bill posted with all its tax to recover the two are the same.
--
-- Only this limit changes in the function; every other rule is as
-- 20261224101000_erp_fixed_assets wrote it. Expands: the code before this
-- migration asks for no more than the net amount, which stays allowed.
CREATE OR REPLACE FUNCTION public.erp_fixed_asset_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    moving text[] := ARRAY['assetStatus', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'capitalizationJournalId', 'disposedOn', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
    net bigint;
    used bigint;
    parts integer;
    total bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."assetStatus" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."capitalizationJournalId" IS NOT NULL OR NEW."submittedAt" IS NOT NULL OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset starts as a draft';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpAssetClass" c WHERE c."id" = NEW."classId" AND c."tenantId" = NEW."tenantId" AND c."bookId" = NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_ASSET_FIXED: the class is of the same book';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset is withdrawn and drafted again, never rewritten';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: versions move by one';
    END IF;
    IF NOT ((OLD."assetStatus" = 'DRAFT' AND NEW."assetStatus" IN ('PENDING_APPROVAL', 'WITHDRAWN'))
         OR (OLD."assetStatus" = 'PENDING_APPROVAL' AND NEW."assetStatus" IN ('ACTIVE', 'REJECTED', 'WITHDRAWN'))
         OR (OLD."assetStatus" = 'ACTIVE' AND NEW."assetStatus" = 'DISPOSED')) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset moves only forward';
    END IF;
    IF (OLD."submittedAt" IS NOT NULL AND NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt")
       OR (NEW."assetStatus" <> 'ACTIVE' AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"
           OR NEW."capitalizationJournalId" IS DISTINCT FROM OLD."capitalizationJournalId")) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an approval is recorded once';
    END IF;
    IF (NEW."assetStatus" IN ('REJECTED', 'WITHDRAWN')) IS DISTINCT FROM (NEW."closedCode" IS NOT NULL AND NEW."closedByUserId" IS NOT NULL AND NEW."closedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: closing an asset says why and by whom';
    END IF;

    -- What is capitalised from one bill or journal line never exceeds it. The
    -- lock orders two requests for the same last euro.
    IF NEW."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE') AND NEW."sourceKind" <> 'OPENING' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        IF NEW."sourceKind" = 'SUPPLIER_BILL' THEN
            SELECT sum(coalesce(l."debitMinor", 0)::bigint - coalesce(l."creditMinor", 0)) INTO net
              FROM "ErpSupplierBill" b JOIN "ErpJournal" own ON own."id" = b."journalId" AND own."status" = 'POSTED'
              JOIN "ErpJournal" j ON j."tenantId" = b."tenantId" AND j."bookId" = b."bookId" AND j."status" = 'POSTED'
               AND (j."id" = own."id" OR EXISTS (SELECT 1 FROM "ErpSourceEvent" e WHERE e."journalId" = j."id" AND e."sourceSystem" = 'ERP_BILL_TAX' AND e."sourceId" = b."id"))
               AND NOT EXISTS (SELECT 1 FROM "ErpJournal" r WHERE r."tenantId" = j."tenantId" AND r."reversesJournalId" = j."id" AND r."status" = 'POSTED')
              JOIN "ErpJournalLine" l ON l."journalId" = j."id" JOIN "ErpAccount" c ON c."id" = l."accountId" AND c."code" = b."expenseAccountCode"
             WHERE b."id" = NEW."sourceBillId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId" AND b."status" = 'APPROVED';
            SELECT coalesce(sum(a."costMinor"), 0) INTO used FROM "FixedAsset" a
             WHERE a."tenantId" = NEW."tenantId" AND a."sourceBillId" = NEW."sourceBillId" AND a."id" <> NEW."id" AND a."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE', 'DISPOSED');
        ELSE
            SELECT sum(coalesce(l."debitMinor", 0)::bigint - coalesce(l."creditMinor", 0)) INTO net
              FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId" JOIN "ErpAccount" c ON c."id" = l."accountId"
             WHERE j."id" = NEW."sourceJournalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND c."code" = NEW."sourceAccount";
            SELECT coalesce(sum(a."costMinor"), 0) INTO used FROM "FixedAsset" a
             WHERE a."tenantId" = NEW."tenantId" AND a."sourceJournalId" = NEW."sourceJournalId" AND a."sourceAccount" = NEW."sourceAccount" AND a."id" <> NEW."id"
               AND a."assetStatus" IN ('PENDING_APPROVAL', 'ACTIVE', 'DISPOSED');
        END IF;
        IF net IS NULL OR used + NEW."costMinor" > net THEN
            RAISE EXCEPTION 'ERP_ASSET_ABOVE_SOURCE: more is capitalised than its purchase';
        END IF;
    END IF;

    IF NEW."assetStatus" = 'ACTIVE' THEN
        SELECT count(*), coalesce(sum("costMinor"), 0) INTO parts, total FROM "FixedAssetComponent" WHERE "assetId" = NEW."id";
        IF parts = 0 OR total <> NEW."costMinor"
           OR (SELECT count(*) FROM "FixedAssetSchedule" WHERE "assetId" = NEW."id" AND "revision" = 1) <> 2 * parts
           OR NOT EXISTS (SELECT 1 FROM "FixedAssetAllocation" WHERE "assetId" = NEW."id" AND "revision" = 1) THEN
            RAISE EXCEPTION 'ERP_ASSET_INCOMPLETE: components add up to the cost, and each has both schedules';
        END IF;
        IF NEW."sourceKind" = 'OPENING' OR NEW."sourceAccount" = NEW."accountsJson" ->> 'costAccount' THEN
            IF NEW."capitalizationJournalId" IS NOT NULL THEN
                RAISE EXCEPTION 'ERP_ASSET_JOURNAL: this asset posts nothing';
            END IF;
        ELSIF NOT erp_fixed_asset_journal_of(NEW."tenantId", NEW."bookId", NEW."capitalizationJournalId", 'FIXED_ASSET', NEW."id") THEN
            RAISE EXCEPTION 'ERP_ASSET_JOURNAL: an approved asset names its own posted journal';
        END IF;
    END IF;
    IF NEW."assetStatus" = 'DISPOSED' AND NOT EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e WHERE e."assetId" = NEW."id" AND e."eventKind" = 'DISPOSAL' AND e."eventStatus" = 'APPROVED' AND e."effectiveOn" = NEW."disposedOn") THEN
        RAISE EXCEPTION 'ERP_ASSET_FIXED: an asset is disposed of by an approved disposal';
    END IF;
    RETURN NEW;
END;
$function$;
