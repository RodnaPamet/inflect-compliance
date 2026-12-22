-- P16.3a: a sales document or a supplier bill posts its tax beside its
-- subledger. A source event may name VAT as a control kind it also keeps;
-- the journal guard accepts a VAT control line on such a source journal and
-- still refuses every other control account that is not the subledger's.

ALTER TABLE "ErpSourceEvent" ADD COLUMN "alsoKeeps" "ErpControlKind"[] NOT NULL DEFAULT ARRAY[]::"ErpControlKind"[];

ALTER TABLE "ErpSourceEvent" ADD CONSTRAINT "ErpSourceEvent_also_keeps_vat_only"
    CHECK ("alsoKeeps" <@ ARRAY['VAT']::"ErpControlKind"[]
       AND NOT ('VAT'::"ErpControlKind" = ANY("alsoKeeps") AND "subledger" IN ('NONE', 'VAT')));

-- ─── A journal: drafted in an open period, posted once and balanced ────────
CREATE OR REPLACE FUNCTION erp_journal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    p RECORD;
    o RECORD;
    agg RECORD;
    src RECORD;
    bad_account text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."number" IS NOT NULL OR NEW."version" <> 1
           OR NEW."postedAt" IS NOT NULL OR NEW."discardedAt" IS NOT NULL
           OR NEW."postedByUserId" IS NOT NULL OR NEW."approvedByUserId" IS NOT NULL
           OR NEW."discardedByUserId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a journal begins as a draft';
        END IF;
        SELECT * INTO p FROM "ErpFiscalPeriod"
         WHERE "id" = NEW."periodId" AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_JOURNAL_PERIOD_MISMATCH: the period is not the book''s';
        END IF;
        IF p."status" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_PERIOD_CLOSED: the period is closed';
        END IF;
        IF NEW."entryDate" < p."startsOn" OR NEW."entryDate" > p."endsOn" OR NEW."currency" <> p."currency" THEN
            RAISE EXCEPTION 'ERP_JOURNAL_PERIOD_MISMATCH: the entry day and currency are the period''s';
        END IF;
        IF NEW."reversesJournalId" IS NOT NULL THEN
            SELECT * INTO o FROM "ErpJournal" WHERE "id" = NEW."reversesJournalId";
            IF NOT FOUND OR o."tenantId" <> NEW."tenantId" OR o."bookId" <> NEW."bookId"
               OR o."status" <> 'POSTED' OR o."kind" = 'REVERSAL' OR NEW."entryDate" < o."entryDate" THEN
                RAISE EXCEPTION 'ERP_JOURNAL_REVERSAL_INVALID: a reversal reverses a posted journal of the book, on or after its day';
            END IF;
        END IF;
        IF NEW."correctsJournalId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpJournal" r
             WHERE r."reversesJournalId" = NEW."correctsJournalId" AND r."status" = 'POSTED'
               AND r."tenantId" = NEW."tenantId" AND r."bookId" = NEW."bookId") THEN
            RAISE EXCEPTION 'ERP_JOURNAL_CORRECTION_INVALID: a correction follows a posted reversal of the journal it corrects';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" <> 'DRAFT' THEN
        RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a posted or discarded journal never changes';
    END IF;
    IF (to_jsonb(NEW) - 'status' - 'number' - 'postedByUserId' - 'approvedByUserId' - 'postedAt'
                     - 'discardedByUserId' - 'discardedAt' - 'version')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'status' - 'number' - 'postedByUserId' - 'approvedByUserId' - 'postedAt'
                     - 'discardedByUserId' - 'discardedAt' - 'version') THEN
        RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a draft is posted or discarded, never edited';
    END IF;
    IF NEW."version" <> OLD."version" + 1 OR NEW."status" = 'DRAFT' THEN
        RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a draft moves once, to posted or discarded';
    END IF;
    IF NEW."status" = 'DISCARDED' THEN
        IF NEW."number" IS NOT NULL OR NEW."postedAt" IS NOT NULL OR NEW."postedByUserId" IS NOT NULL
           OR NEW."approvedByUserId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a discarded draft carries no posting';
        END IF;
        RETURN NEW;
    END IF;

    -- POSTED. The period is read under a share lock, so a close in flight
    -- waits for this posting, or this posting sees the period closed.
    SELECT * INTO p FROM "ErpFiscalPeriod" WHERE "id" = NEW."periodId" FOR SHARE;
    IF NOT FOUND OR p."status" <> 'OPEN' THEN
        RAISE EXCEPTION 'ERP_PERIOD_CLOSED: the period is closed';
    END IF;
    IF NEW."discardedAt" IS NOT NULL OR NEW."discardedByUserId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_JOURNAL_FIXED: a posted journal is not discarded';
    END IF;
    SELECT count(*) AS n, coalesce(sum("debitMinor"), 0) AS d, coalesce(sum("creditMinor"), 0) AS c
      INTO agg FROM "ErpJournalLine" WHERE "journalId" = NEW."id";
    IF agg.n <> NEW."lineCount" OR agg.n < 2 OR agg.d <> agg.c OR agg.d <> NEW."totalMinor" THEN
        RAISE EXCEPTION 'ERP_JOURNAL_UNBALANCED: debits and credits differ, or the lines are not the draft''s';
    END IF;
    SELECT a."code" INTO bad_account
      FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."id" = l."accountId"
     WHERE l."journalId" = NEW."id"
       AND (a."bookId" <> NEW."bookId" OR a."kind" <> 'POSTING'
            OR a."effectiveFrom" > NEW."entryDate"
            OR (a."effectiveTo" IS NOT NULL AND a."effectiveTo" < NEW."entryDate"))
     LIMIT 1;
    IF bad_account IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_ACCOUNT_NOT_POSTABLE: account % takes no posting on this day', bad_account;
    END IF;
    IF NOT NEW."restricted" AND EXISTS (
        SELECT 1 FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."id" = l."accountId"
         WHERE l."journalId" = NEW."id" AND a."restricted") THEN
        RAISE EXCEPTION 'ERP_JOURNAL_RESTRICTION: a journal touching a restricted account is restricted';
    END IF;
    SELECT * INTO src FROM "ErpSourceEvent" WHERE "journalId" = NEW."id";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_JOURNAL_SOURCE_MISSING: a posted journal names its source';
    END IF;
    IF (NEW."kind" = 'MANUAL' AND src."sourceSystem" <> 'MANUAL')
       OR (NEW."kind" = 'OPENING' AND src."sourceSystem" <> 'OPENING')
       OR (NEW."kind" = 'REVERSAL' AND src."sourceSystem" <> 'REVERSAL')
       OR (NEW."kind" = 'SOURCE' AND src."sourceSystem" IN ('MANUAL', 'OPENING', 'REVERSAL')) THEN
        RAISE EXCEPTION 'ERP_JOURNAL_SOURCE_MISSING: the source does not match the journal''s kind';
    END IF;
    -- Control accounts are kept by their subledger: a manual journal never
    -- touches one, and a source journal only its own subledger's and the
    -- control kinds its source event also keeps (P16.3a: VAT).
    SELECT a."code" INTO bad_account
      FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."id" = l."accountId"
     WHERE l."journalId" = NEW."id" AND a."controlKind" <> 'NONE'
       AND ((NEW."kind" = 'MANUAL')
         OR (NEW."kind" = 'SOURCE' AND a."controlKind" <> src."subledger"
             AND NOT (a."controlKind" = ANY(src."alsoKeeps"))))
     LIMIT 1;
    IF bad_account IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_CONTROL_ACCOUNT_PROTECTED: account % is kept by its subledger', bad_account;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_journal_guard ON "ErpJournal";
CREATE TRIGGER erp_journal_guard BEFORE INSERT OR UPDATE ON "ErpJournal"
    FOR EACH ROW EXECUTE FUNCTION erp_journal_guard();

