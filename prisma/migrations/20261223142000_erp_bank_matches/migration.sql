-- Inflect Business P20.2: matches between bank transactions and the books.

-- CreateTable
CREATE TABLE "ErpBankMatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "matchStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposalSource" TEXT NOT NULL,
    "proposedByUserId" TEXT NOT NULL,
    "reasonCodes" TEXT[],
    "matchScore" INTEGER NOT NULL,
    "entryDay" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "bookMinor" INTEGER NOT NULL,
    "fiscalReceiptRef" TEXT,
    "matchNote" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectionCode" TEXT,
    "journalId" TEXT,
    "unmatchCode" TEXT,
    "unmatchDay" DATE,
    "unmatchRequestedByUserId" TEXT,
    "unmatchRequestedAt" TIMESTAMP(3),
    "unmatchedByUserId" TEXT,
    "unmatchedAt" TIMESTAMP(3),
    "reversalJournalId" TEXT,
    "returnedByMatchId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankMatchMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "takenMinor" INTEGER NOT NULL,
    "rate" TEXT NOT NULL,
    "bookMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankMatchMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankMatchTarget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "targetKind" TEXT NOT NULL,
    "signedMinor" INTEGER NOT NULL,
    "openItemId" TEXT,
    "customerId" TEXT,
    "supplierId" TEXT,
    "accountId" TEXT NOT NULL,
    "documentRef" TEXT,
    "returnsMatchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankMatchTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpBankMatch_tenantId_bookId_matchStatus_createdAt_idx" ON "ErpBankMatch"("tenantId", "bookId", "matchStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ErpBankMatch_tenantId_journalId_idx" ON "ErpBankMatch"("tenantId", "journalId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankMatch_tenantId_commandId_key" ON "ErpBankMatch"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpBankMatchMovement_tenantId_movementId_idx" ON "ErpBankMatchMovement"("tenantId", "movementId");

-- CreateIndex
CREATE INDEX "ErpBankMatchMovement_movementId_idx" ON "ErpBankMatchMovement"("movementId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankMatchMovement_matchId_movementId_key" ON "ErpBankMatchMovement"("matchId", "movementId");

-- CreateIndex
CREATE INDEX "ErpBankMatchTarget_tenantId_openItemId_idx" ON "ErpBankMatchTarget"("tenantId", "openItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankMatchTarget_matchId_position_key" ON "ErpBankMatchTarget"("matchId", "position");

-- AddForeignKey
ALTER TABLE "ErpBankMatch" ADD CONSTRAINT "ErpBankMatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMatchMovement" ADD CONSTRAINT "ErpBankMatchMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMatchMovement" ADD CONSTRAINT "ErpBankMatchMovement_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "ErpBankMatch"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMatchMovement" ADD CONSTRAINT "ErpBankMatchMovement_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES "ErpBankMovement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMatchTarget" ADD CONSTRAINT "ErpBankMatchTarget_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMatchTarget" ADD CONSTRAINT "ErpBankMatchTarget_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "ErpBankMatch"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpBankMatch" ADD CONSTRAINT "ErpBankMatch_shape"
    CHECK ("matchStatus" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'UNMATCH_REQUESTED', 'UNMATCHED', 'RETURNED')
       AND "proposalSource" IN ('PERSON', 'AGENT')
       AND "reasonCodes" IS NOT NULL
       AND "reasonCodes" <@ ARRAY['REFERENCE', 'AMOUNT_EXACT', 'AMOUNT_PARTIAL', 'AMOUNT_OVER', 'AMOUNT_COMBINED', 'COUNTERPARTY_ACCOUNT', 'COUNTERPARTY_NAME',
                                  'DATE_NEAR', 'CURRENCY_DIFFERS', 'OWN_ACCOUNTS', 'REVERSES_PAYMENT', 'CHOSEN_BY_HAND']::text[]
       AND "matchScore" BETWEEN 0 AND 100
       AND "currency" ~ '^[A-Z]{3}$'
       AND "bookMinor" BETWEEN -2000000000 AND 2000000000
       AND ("fiscalReceiptRef" IS NULL OR char_length("fiscalReceiptRef") BETWEEN 1 AND 60)
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND (("matchStatus" = 'PROPOSED') = ("decidedAt" IS NULL)) AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND (("matchStatus" = 'REJECTED') = ("rejectionCode" IS NOT NULL))
       AND ("rejectionCode" IS NULL OR "rejectionCode" IN ('WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'NOT_ENOUGH_EVIDENCE', 'OTHER'))
       AND (("matchStatus" IN ('PROPOSED', 'REJECTED')) = ("journalId" IS NULL))
       -- The approver is never the proposer.
       AND ("matchStatus" IN ('PROPOSED', 'REJECTED') OR "decidedByUserId" <> "proposedByUserId")
       AND (("unmatchCode" IS NULL) = ("unmatchRequestedAt" IS NULL)) AND (("unmatchCode" IS NULL) = ("unmatchRequestedByUserId" IS NULL))
       AND (("unmatchCode" IS NULL) = ("unmatchDay" IS NULL))
       AND ("unmatchCode" IS NULL OR "unmatchCode" IN ('WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'WRONG_ACCOUNT', 'OTHER'))
       AND ("matchStatus" NOT IN ('UNMATCH_REQUESTED', 'UNMATCHED') OR "unmatchCode" IS NOT NULL)
       AND (("matchStatus" = 'UNMATCHED') = ("reversalJournalId" IS NOT NULL)) AND (("matchStatus" = 'UNMATCHED') = ("unmatchedAt" IS NOT NULL))
       AND (("unmatchedAt" IS NULL) = ("unmatchedByUserId" IS NULL))
       AND ("unmatchedByUserId" IS NULL OR "unmatchedByUserId" <> "unmatchRequestedByUserId")
       AND (("matchStatus" = 'RETURNED') = ("returnedByMatchId" IS NOT NULL))
       AND "version" >= 1);

ALTER TABLE "ErpBankMatchMovement" ADD CONSTRAINT "ErpBankMatchMovement_shape"
    CHECK ("position" BETWEEN 1 AND 100
       AND "takenMinor" <> 0 AND "takenMinor" BETWEEN -2000000000 AND 2000000000
       AND "bookMinor" <> 0 AND "bookMinor" BETWEEN -2000000000 AND 2000000000
       AND sign("takenMinor") = sign("bookMinor")
       AND "rate" ~ '^(0|[1-9][0-9]{0,5})(\.[0-9]{1,9})?$' AND "rate" ~ '[1-9]'
       AND ("rate" <> '1' OR "takenMinor" = "bookMinor"));

ALTER TABLE "ErpBankMatchTarget" ADD CONSTRAINT "ErpBankMatchTarget_shape"
    CHECK ("position" BETWEEN 1 AND 100
       AND "targetKind" IN ('OPEN_ITEM', 'ON_ACCOUNT', 'FEE', 'DISCOUNT', 'FX_DIFFERENCE', 'TRANSFER', 'OTHER', 'RETURN')
       AND "signedMinor" <> 0 AND "signedMinor" BETWEEN -2000000000 AND 2000000000
       AND (("targetKind" IN ('OPEN_ITEM')) = ("openItemId" IS NOT NULL))
       AND (("targetKind" = 'RETURN') = ("returnsMatchId" IS NOT NULL))
       AND ("customerId" IS NULL OR "supplierId" IS NULL)
       AND (("targetKind" IN ('OPEN_ITEM', 'ON_ACCOUNT', 'RETURN')) = ("customerId" IS NOT NULL OR "supplierId" IS NOT NULL))
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 60));

-- ─── A match: what it says is frozen; it moves one step at a time ──────────
-- The money a transaction holds is shared by the matches in the books, never
-- exceeded: counted when a match is approved, under the book's lock.
CREATE OR REPLACE FUNCTION erp_bank_match_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    frozen text[] := ARRAY['id', 'tenantId', 'bookId', 'proposalSource', 'proposedByUserId', 'reasonCodes', 'matchScore', 'entryDay',
                           'currency', 'bookMinor', 'fiscalReceiptRef', 'matchNote', 'commandId', 'commandHash', 'createdAt'];
    over_id text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."matchStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: a match begins as a proposal';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: the book is not this workspace''s';
        END IF;
        RETURN NEW;
    END IF;
    -- A key-rotation sweep re-wrapping the note's ciphertext.
    IF (to_jsonb(NEW) - 'matchNote') = (to_jsonb(OLD) - 'matchNote') AND OLD."matchNote" ~ '^v[12]:' AND (NEW."matchNote" ~ '^v2:' OR (OLD."matchNote" ~ '^v1:' AND NEW."matchNote" ~ '^v1:')) THEN
        RETURN NEW;
    END IF;
    IF (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(NEW)) AS e(k, v) WHERE k = ANY (frozen))
       IS DISTINCT FROM (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(OLD)) AS e(k, v) WHERE k = ANY (frozen))
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."journalId" IS NOT NULL AND NEW."journalId" IS DISTINCT FROM OLD."journalId")
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId")) THEN
        RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: what a match says never changes';
    END IF;
    IF NOT ((OLD."matchStatus" = 'PROPOSED' AND NEW."matchStatus" IN ('APPROVED', 'REJECTED'))
         OR (OLD."matchStatus" = 'APPROVED' AND NEW."matchStatus" IN ('UNMATCH_REQUESTED', 'RETURNED'))
         OR (OLD."matchStatus" = 'UNMATCH_REQUESTED' AND NEW."matchStatus" IN ('UNMATCHED', 'APPROVED'))
         -- The return itself was a mistake and was undone.
         OR (OLD."matchStatus" = 'RETURNED' AND NEW."matchStatus" = 'APPROVED')) THEN
        RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: a match does not move from % to %', OLD."matchStatus", NEW."matchStatus";
    END IF;
    IF OLD."matchStatus" = 'PROPOSED' AND NEW."matchStatus" = 'APPROVED' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        IF NOT EXISTS (
            SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
             WHERE j."id" = NEW."journalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED'
               AND s."sourceSystem" = 'ERP_BANK' AND s."sourceId" = NEW."id") THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_JOURNAL: an approved match has its own posted journal';
        END IF;
        SELECT mm."movementId" INTO over_id
          FROM "ErpBankMatchMovement" mm JOIN "ErpBankMovement" m ON m."id" = mm."movementId"
         WHERE mm."matchId" = NEW."id"
           AND abs(mm."takenMinor")::bigint + coalesce((
                 SELECT sum(abs(o."takenMinor")) FROM "ErpBankMatchMovement" o JOIN "ErpBankMatch" k ON k."id" = o."matchId"
                  WHERE o."movementId" = mm."movementId" AND o."matchId" <> NEW."id"
                    AND k."matchStatus" IN ('APPROVED', 'UNMATCH_REQUESTED', 'RETURNED')), 0) > abs(m."signedMinor")::bigint
         LIMIT 1;
        IF over_id IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_BANK_MOVEMENT_EXCEEDED: the transaction does not hold that much';
        END IF;
        IF EXISTS (
            SELECT 1 FROM "ErpBankMatchMovement" mm JOIN "ErpBankMovement" m ON m."id" = mm."movementId"
             WHERE mm."matchId" = NEW."id" AND m."duplicateOfMovementId" IS NOT NULL) THEN
            RAISE EXCEPTION 'ERP_BANK_MOVEMENT_DUPLICATE: a transaction marked as a duplicate pays nothing';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_match_guard ON "ErpBankMatch";
CREATE TRIGGER erp_bank_match_guard BEFORE INSERT OR UPDATE ON "ErpBankMatch"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_match_guard();

-- Both sides of a match sum to its cash effect, checked at commit.
CREATE OR REPLACE FUNCTION erp_bank_match_sums() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moved bigint;
    paid bigint;
    n int;
BEGIN
    SELECT coalesce(sum("bookMinor"), 0), count(*) INTO moved, n FROM "ErpBankMatchMovement" WHERE "matchId" = NEW."id";
    SELECT coalesce(sum("signedMinor"), 0) INTO paid FROM "ErpBankMatchTarget" WHERE "matchId" = NEW."id";
    IF n = 0 OR moved <> NEW."bookMinor" OR paid <> NEW."bookMinor" THEN
        RAISE EXCEPTION 'ERP_BANK_MATCH_UNBALANCED: a match''s money is what it paid';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_match_sums ON "ErpBankMatch";
CREATE CONSTRAINT TRIGGER erp_bank_match_sums AFTER INSERT ON "ErpBankMatch"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_bank_match_sums();

-- The two sides are written with their proposal and never change.
CREATE OR REPLACE FUNCTION erp_bank_match_part_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    k RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: what a match says never changes';
    END IF;
    SELECT * INTO k FROM "ErpBankMatch" WHERE "id" = NEW."matchId";
    -- `xmin` is the transaction that wrote the match: a side is added only then.
    IF k."id" IS NULL OR k."tenantId" <> NEW."tenantId" OR k."matchStatus" <> 'PROPOSED' OR k."version" <> 1
       OR (SELECT m.xmin FROM "ErpBankMatch" m WHERE m."id" = NEW."matchId") <> pg_current_xact_id()::xid THEN
        RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: a match''s sides are written with it';
    END IF;
    IF TG_TABLE_NAME = 'ErpBankMatchMovement' THEN
        IF NOT EXISTS (
            SELECT 1 FROM "ErpBankMovement" m
             WHERE m."id" = NEW."movementId" AND m."tenantId" = NEW."tenantId" AND m."bookId" = k."bookId"
               AND sign(m."signedMinor") = sign(NEW."takenMinor") AND abs(NEW."takenMinor") <= abs(m."signedMinor")
               AND (NEW."rate" <> '1' OR m."currency" = k."currency")) THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: a match takes from its book''s transactions, never more than each holds';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_match_movement_guard ON "ErpBankMatchMovement";
CREATE TRIGGER erp_bank_match_movement_guard BEFORE INSERT OR UPDATE ON "ErpBankMatchMovement"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_match_part_guard();
DROP TRIGGER IF EXISTS erp_bank_match_target_guard ON "ErpBankMatchTarget";
CREATE TRIGGER erp_bank_match_target_guard BEFORE INSERT OR UPDATE ON "ErpBankMatchTarget"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_match_part_guard();

-- A transaction in the books, or proposed for them, is not a duplicate: its
-- match is undone or rejected first. Taken under the book's lock, as an
-- approval is, so the two never both win.
CREATE OR REPLACE FUNCTION erp_bank_movement_duplicate_unmatched() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
    IF EXISTS (
        SELECT 1 FROM "ErpBankMatchMovement" mm JOIN "ErpBankMatch" k ON k."id" = mm."matchId"
         WHERE mm."movementId" = NEW."id" AND k."matchStatus" IN ('PROPOSED', 'APPROVED', 'UNMATCH_REQUESTED', 'RETURNED')) THEN
        RAISE EXCEPTION 'ERP_BANK_MOVEMENT_MATCHED: a matched transaction is unmatched before it is marked as a duplicate';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_movement_duplicate_unmatched ON "ErpBankMovement";
CREATE TRIGGER erp_bank_movement_duplicate_unmatched BEFORE UPDATE OF "duplicateOfMovementId" ON "ErpBankMovement"
    FOR EACH ROW WHEN (NEW."duplicateOfMovementId" IS NOT NULL AND OLD."duplicateOfMovementId" IS NULL)
    EXECUTE FUNCTION erp_bank_movement_duplicate_unmatched();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBankMatch" TO app_user;
        GRANT SELECT, INSERT ON "ErpBankMatchMovement", "ErpBankMatchTarget" TO app_user;
        REVOKE UPDATE ON "ErpBankMatchMovement", "ErpBankMatchTarget" FROM app_user;
        REVOKE DELETE ON "ErpBankMatch", "ErpBankMatchMovement", "ErpBankMatchTarget" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBankMatch', 'ErpBankMatchMovement', 'ErpBankMatchTarget']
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
