-- CreateEnum
CREATE TYPE "ErpJournalKind" AS ENUM ('MANUAL', 'OPENING', 'SOURCE', 'REVERSAL');

-- CreateEnum
CREATE TYPE "ErpJournalStatus" AS ENUM ('DRAFT', 'POSTED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "ErpCounterpartyKind" AS ENUM ('CUSTOMER', 'SUPPLIER');

-- CreateTable
CREATE TABLE "ErpJournal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "number" INTEGER,
    "kind" "ErpJournalKind" NOT NULL,
    "status" "ErpJournalStatus" NOT NULL DEFAULT 'DRAFT',
    "entryDate" DATE NOT NULL,
    "documentDate" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "memo" TEXT,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "totalMinor" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "commandKey" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "reversesJournalId" TEXT,
    "correctsJournalId" TEXT,
    "controlTotalsJson" JSONB,
    "draftedByUserId" TEXT,
    "postedByUserId" TEXT,
    "approvedByUserId" TEXT,
    "discardedByUserId" TEXT,
    "postedAt" TIMESTAMP(3),
    "discardedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpJournal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpJournalLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "debitMinor" INTEGER NOT NULL DEFAULT 0,
    "creditMinor" INTEGER NOT NULL DEFAULT 0,
    "amountMinor" INTEGER NOT NULL,
    "lineCurrency" TEXT NOT NULL,
    "rate" TEXT NOT NULL,
    "costCenterId" TEXT,
    "projectId" TEXT,
    "departmentId" TEXT,
    "counterpartyKind" "ErpCounterpartyKind",
    "customerId" TEXT,
    "supplierId" TEXT,
    "documentRef" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpJournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpSourceEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sourceSystem" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "effectType" TEXT NOT NULL,
    "subledger" "ErpControlKind" NOT NULL DEFAULT 'NONE',
    "payloadHash" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSourceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpOpenItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "counterpartyKind" "ErpCounterpartyKind" NOT NULL,
    "customerId" TEXT,
    "supplierId" TEXT,
    "documentRef" TEXT,
    "signedMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "entryDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpOpenItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpJournal_reversesJournalId_idx" ON "ErpJournal"("reversesJournalId");

-- CreateIndex
CREATE INDEX "ErpJournal_tenantId_bookId_status_entryDate_idx" ON "ErpJournal"("tenantId", "bookId", "status", "entryDate");

-- CreateIndex
CREATE INDEX "ErpJournal_periodId_idx" ON "ErpJournal"("periodId");

-- CreateIndex
CREATE INDEX "ErpJournal_correctsJournalId_idx" ON "ErpJournal"("correctsJournalId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpJournal_bookId_commandKey_key" ON "ErpJournal"("bookId", "commandKey");

-- CreateIndex
CREATE INDEX "ErpJournalLine_tenantId_accountId_idx" ON "ErpJournalLine"("tenantId", "accountId");

-- CreateIndex
CREATE INDEX "ErpJournalLine_costCenterId_idx" ON "ErpJournalLine"("costCenterId");

-- CreateIndex
CREATE INDEX "ErpJournalLine_projectId_idx" ON "ErpJournalLine"("projectId");

-- CreateIndex
CREATE INDEX "ErpJournalLine_departmentId_idx" ON "ErpJournalLine"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpJournalLine_journalId_lineNo_key" ON "ErpJournalLine"("journalId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSourceEvent_journalId_key" ON "ErpSourceEvent"("journalId");

-- CreateIndex
CREATE INDEX "ErpSourceEvent_tenantId_bookId_createdAt_idx" ON "ErpSourceEvent"("tenantId", "bookId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSourceEvent_bookId_eventId_key" ON "ErpSourceEvent"("bookId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSourceEvent_bookId_sourceSystem_documentType_sourceId_re_key" ON "ErpSourceEvent"("bookId", "sourceSystem", "documentType", "sourceId", "revision", "effectType");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOpenItem_lineId_key" ON "ErpOpenItem"("lineId");

-- CreateIndex
CREATE INDEX "ErpOpenItem_tenantId_bookId_accountId_idx" ON "ErpOpenItem"("tenantId", "bookId", "accountId");

-- CreateIndex
CREATE INDEX "ErpOpenItem_journalId_idx" ON "ErpOpenItem"("journalId");

-- AddForeignKey
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "ErpFiscalPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_reversesJournalId_fkey" FOREIGN KEY ("reversesJournalId") REFERENCES "ErpJournal"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_correctsJournalId_fkey" FOREIGN KEY ("correctsJournalId") REFERENCES "ErpJournal"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "ErpJournal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ErpAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "ErpDimensionValue"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ErpDimensionValue"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "ErpDimensionValue"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSourceEvent" ADD CONSTRAINT "ErpSourceEvent_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "ErpJournal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSourceEvent" ADD CONSTRAINT "ErpSourceEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpOpenItem" ADD CONSTRAINT "ErpOpenItem_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "ErpJournal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpOpenItem" ADD CONSTRAINT "ErpOpenItem_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "ErpJournalLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpOpenItem" ADD CONSTRAINT "ErpOpenItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Numbering and openings ────────────────────────────────────────────────
-- A posted journal's number is unique in its book; a journal has one
-- reversal that is not discarded; a book has one posted opening.
CREATE UNIQUE INDEX "ErpJournal_bookId_number_key" ON "ErpJournal"("bookId", "number") WHERE "number" IS NOT NULL;
CREATE UNIQUE INDEX "ErpJournal_reversesJournalId_live_key" ON "ErpJournal"("reversesJournalId") WHERE "reversesJournalId" IS NOT NULL AND "status" <> 'DISCARDED';
CREATE UNIQUE INDEX "ErpJournal_bookId_posted_opening_key" ON "ErpJournal"("bookId") WHERE "kind" = 'OPENING' AND "status" = 'POSTED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpJournal" ADD CONSTRAINT "ErpJournal_shape"
    CHECK ("currency" ~ '^[A-Z]{3}$'
       AND "totalMinor" BETWEEN 1 AND 2000000000
       AND "lineCount" BETWEEN 2 AND 200
       AND ("memo" IS NULL OR char_length("memo") <= 500)
       AND char_length("commandKey") BETWEEN 1 AND 240
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND ("number" IS NULL OR "number" >= 1)
       AND (("status" = 'POSTED') = ("number" IS NOT NULL AND "postedAt" IS NOT NULL))
       AND (("status" = 'DISCARDED') = ("discardedAt" IS NOT NULL))
       AND (("kind" = 'REVERSAL') = ("reversesJournalId" IS NOT NULL))
       AND ("kind" <> 'REVERSAL' OR "restricted")
       AND ("reversesJournalId" IS NULL OR "reversesJournalId" <> "id")
       AND ("correctsJournalId" IS NULL OR "correctsJournalId" <> "id")
       AND ("controlTotalsJson" IS NULL OR "kind" = 'OPENING')
       AND ("status" <> 'POSTED' OR NOT "restricted"
            OR ("approvedByUserId" IS NOT NULL AND "approvedByUserId" IS DISTINCT FROM "draftedByUserId"))
       AND "version" >= 1);

ALTER TABLE "ErpJournalLine" ADD CONSTRAINT "ErpJournalLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 200
       AND "debitMinor" BETWEEN 0 AND 2000000000
       AND "creditMinor" BETWEEN 0 AND 2000000000
       AND (("debitMinor" > 0) <> ("creditMinor" > 0))
       AND "amountMinor" BETWEEN 1 AND 2000000000
       AND "lineCurrency" ~ '^[A-Z]{3}$'
       AND "rate" ~ '^(0|[1-9][0-9]{0,5})(\.[0-9]{1,9})?$' AND "rate" ~ '[1-9]'
       AND (("counterpartyKind" IS NULL AND "customerId" IS NULL AND "supplierId" IS NULL)
         OR ("counterpartyKind" = 'CUSTOMER' AND "customerId" IS NOT NULL AND "supplierId" IS NULL)
         OR ("counterpartyKind" = 'SUPPLIER' AND "supplierId" IS NOT NULL AND "customerId" IS NULL))
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 60)
       AND ("memo" IS NULL OR char_length("memo") <= 300));

ALTER TABLE "ErpSourceEvent" ADD CONSTRAINT "ErpSourceEvent_shape"
    CHECK (char_length("eventId") BETWEEN 1 AND 200
       AND "sourceSystem" ~ '^[A-Z][A-Z0-9_]{1,31}$'
       AND "documentType" ~ '^[A-Z][A-Z0-9_]{1,31}$'
       AND "effectType" ~ '^[A-Z][A-Z0-9_]{1,31}$'
       AND char_length("sourceId") BETWEEN 1 AND 120
       AND "revision" >= 1
       AND "payloadHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "ErpOpenItem" ADD CONSTRAINT "ErpOpenItem_shape"
    CHECK ("signedMinor" <> 0
       AND "currency" ~ '^[A-Z]{3}$'
       AND (("counterpartyKind" = 'CUSTOMER' AND "customerId" IS NOT NULL AND "supplierId" IS NULL)
         OR ("counterpartyKind" = 'SUPPLIER' AND "supplierId" IS NOT NULL AND "customerId" IS NULL)));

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
    -- touches one, and a source journal only its own subledger's.
    SELECT a."code" INTO bad_account
      FROM "ErpJournalLine" l JOIN "ErpAccount" a ON a."id" = l."accountId"
     WHERE l."journalId" = NEW."id" AND a."controlKind" <> 'NONE'
       AND ((NEW."kind" = 'MANUAL')
         OR (NEW."kind" = 'SOURCE' AND a."controlKind" <> src."subledger"))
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

-- ─── A line: written once, into a draft, against the book's records ────────
CREATE OR REPLACE FUNCTION erp_journal_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    j RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_JOURNAL_LINE_FIXED: a journal line never changes';
    END IF;
    SELECT * INTO j FROM "ErpJournal" WHERE "id" = NEW."journalId";
    IF NOT FOUND OR j."tenantId" <> NEW."tenantId" OR j."bookId" <> NEW."bookId" OR j."status" <> 'DRAFT' THEN
        RAISE EXCEPTION 'ERP_JOURNAL_LINE_FIXED: lines are written into a draft of the book';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpAccount" a WHERE a."id" = NEW."accountId" AND a."bookId" = NEW."bookId") THEN
        RAISE EXCEPTION 'ERP_ACCOUNT_NOT_POSTABLE: the account is not the book''s';
    END IF;
    IF (NEW."costCenterId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ErpDimensionValue" v
            WHERE v."id" = NEW."costCenterId" AND v."bookId" = NEW."bookId" AND v."dimension" = 'COST_CENTER'))
       OR (NEW."projectId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ErpDimensionValue" v
            WHERE v."id" = NEW."projectId" AND v."bookId" = NEW."bookId" AND v."dimension" = 'PROJECT'))
       OR (NEW."departmentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ErpDimensionValue" v
            WHERE v."id" = NEW."departmentId" AND v."bookId" = NEW."bookId" AND v."dimension" = 'DEPARTMENT')) THEN
        RAISE EXCEPTION 'ERP_DIMENSION_INVALID: a dimension value is the book''s, of its own dimension';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_journal_line_guard ON "ErpJournalLine";
CREATE TRIGGER erp_journal_line_guard BEFORE INSERT OR UPDATE ON "ErpJournalLine"
    FOR EACH ROW EXECUTE FUNCTION erp_journal_line_guard();

-- ─── A source event: written once, for a draft about to post ───────────────
CREATE OR REPLACE FUNCTION erp_source_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_SOURCE_EVENT_FIXED: a source event never changes';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpJournal" j
                    WHERE j."id" = NEW."journalId" AND j."tenantId" = NEW."tenantId"
                      AND j."bookId" = NEW."bookId" AND j."status" = 'DRAFT') THEN
        RAISE EXCEPTION 'ERP_SOURCE_EVENT_FIXED: a source event names a draft of the book';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_source_event_guard ON "ErpSourceEvent";
CREATE TRIGGER erp_source_event_guard BEFORE INSERT OR UPDATE ON "ErpSourceEvent"
    FOR EACH ROW EXECUTE FUNCTION erp_source_event_guard();

-- ─── An open item: written once, from a posted line on a receivable or
-- payable control account, carrying that line's signed amount ─────────────
CREATE OR REPLACE FUNCTION erp_open_item_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_OPEN_ITEM_FIXED: an open item never changes';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "ErpJournalLine" l
          JOIN "ErpJournal" j ON j."id" = l."journalId"
          JOIN "ErpAccount" a ON a."id" = l."accountId"
         WHERE l."id" = NEW."lineId" AND l."journalId" = NEW."journalId"
           AND l."tenantId" = NEW."tenantId" AND l."bookId" = NEW."bookId"
           AND l."accountId" = NEW."accountId" AND j."status" = 'POSTED'
           AND a."controlKind" IN ('RECEIVABLE', 'PAYABLE')
           AND NEW."signedMinor" = l."debitMinor" - l."creditMinor"
           AND NEW."currency" = j."currency" AND NEW."entryDate" = j."entryDate"
           AND l."counterpartyKind" IS NOT DISTINCT FROM NEW."counterpartyKind"
           AND l."customerId" IS NOT DISTINCT FROM NEW."customerId"
           AND l."supplierId" IS NOT DISTINCT FROM NEW."supplierId"
           AND l."documentRef" IS NOT DISTINCT FROM NEW."documentRef") THEN
        RAISE EXCEPTION 'ERP_OPEN_ITEM_FIXED: an open item is a posted control line''s own';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_open_item_guard ON "ErpOpenItem";
CREATE TRIGGER erp_open_item_guard BEFORE INSERT OR UPDATE ON "ErpOpenItem"
    FOR EACH ROW EXECUTE FUNCTION erp_open_item_guard();

-- Statutory records: lines, sources and open items are written once; the
-- application deletes none of them. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpJournal" TO app_user;
        GRANT SELECT, INSERT ON "ErpJournalLine", "ErpSourceEvent", "ErpOpenItem" TO app_user;
        REVOKE UPDATE ON "ErpJournalLine", "ErpSourceEvent", "ErpOpenItem" FROM app_user;
        REVOKE DELETE ON "ErpJournal", "ErpJournalLine", "ErpSourceEvent", "ErpOpenItem" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpJournal', 'ErpJournalLine', 'ErpSourceEvent', 'ErpOpenItem']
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
