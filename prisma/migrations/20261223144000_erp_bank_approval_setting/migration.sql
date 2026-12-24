-- Inflect Business P20 (owner decision, 2026-12-22): two people prepare and
-- approve a bank match, and a workspace's administrator may let one person do
-- both. The setting is one row per workspace and starts at two people. What
-- one person did alone says so on the row, for good, and the database admits
-- it only while the setting allows it.

-- CreateTable
CREATE TABLE "ErpBankApprovalSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "onePersonMayDecide" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpBankApprovalSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankApprovalSetting_tenantId_key" ON "ErpBankApprovalSetting"("tenantId");

-- AddForeignKey
ALTER TABLE "ErpBankApprovalSetting" ADD CONSTRAINT "ErpBankApprovalSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "ErpBankMatch" ADD COLUMN "decidedAlone" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "unmatchedAlone" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ErpJournal" ADD COLUMN "approvedAlone" BOOLEAN NOT NULL DEFAULT false;

-- ─── The setting: one version at a time ────────────────────────────────────
ALTER TABLE "ErpBankApprovalSetting" ADD CONSTRAINT "ErpBankApprovalSetting_version" CHECK ("version" >= 1);

CREATE OR REPLACE FUNCTION erp_bank_approval_setting_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."createdAt" <> OLD."createdAt" OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BANK_APPROVAL_SETTING_FIXED: a change is the next version of the workspace''s setting';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_approval_setting_guard ON "ErpBankApprovalSetting";
CREATE TRIGGER erp_bank_approval_setting_guard BEFORE UPDATE ON "ErpBankApprovalSetting"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_approval_setting_guard();

-- ─── What one person did alone says so ─────────────────────────────────────
ALTER TABLE "ErpBankMatch" DROP CONSTRAINT "ErpBankMatch_shape";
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
       -- The approver is not the proposer, unless the row says one person did both.
       AND ("matchStatus" IN ('PROPOSED', 'REJECTED') OR ("decidedByUserId" = "proposedByUserId") = "decidedAlone")
       AND ("matchStatus" NOT IN ('PROPOSED', 'REJECTED') OR NOT "decidedAlone")
       AND (("unmatchCode" IS NULL) = ("unmatchRequestedAt" IS NULL)) AND (("unmatchCode" IS NULL) = ("unmatchRequestedByUserId" IS NULL))
       AND (("unmatchCode" IS NULL) = ("unmatchDay" IS NULL))
       AND ("unmatchCode" IS NULL OR "unmatchCode" IN ('WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'WRONG_ACCOUNT', 'OTHER'))
       AND ("matchStatus" NOT IN ('UNMATCH_REQUESTED', 'UNMATCHED') OR "unmatchCode" IS NOT NULL)
       AND (("matchStatus" = 'UNMATCHED') = ("reversalJournalId" IS NOT NULL)) AND (("matchStatus" = 'UNMATCHED') = ("unmatchedAt" IS NOT NULL))
       AND (("unmatchedAt" IS NULL) = ("unmatchedByUserId" IS NULL))
       AND CASE WHEN "unmatchedByUserId" IS NULL THEN NOT "unmatchedAlone" ELSE ("unmatchedByUserId" = "unmatchRequestedByUserId") = "unmatchedAlone" END
       AND (("matchStatus" = 'RETURNED') = ("returnedByMatchId" IS NOT NULL))
       AND "version" >= 1);

ALTER TABLE "ErpJournal" DROP CONSTRAINT "ErpJournal_shape";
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
            OR ("approvedByUserId" IS NOT NULL AND ("approvedByUserId" IS NOT DISTINCT FROM "draftedByUserId") = "approvedAlone"))
       AND ("kind" = 'REVERSAL' OR NOT "approvedAlone")
       AND "version" >= 1);

-- Whether the workspace lets one person do both, read under a share lock, so
-- a change of the setting and an act under it take turns.
CREATE OR REPLACE FUNCTION erp_bank_one_person_allowed(tenant text) RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
    allowed boolean;
BEGIN
    SELECT s."onePersonMayDecide" INTO allowed FROM "ErpBankApprovalSetting" s WHERE s."tenantId" = tenant FOR SHARE;
    RETURN coalesce(allowed, false);
END;
$$;

-- A match is marked as one person's in the step that makes it so, and never
-- again. Fires before `erp_bank_match_guard`, which holds everything else.
CREATE OR REPLACE FUNCTION erp_bank_match_alone_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."decidedAlone" OR NEW."unmatchedAlone" THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: a match begins as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."decidedAlone" IS DISTINCT FROM OLD."decidedAlone" THEN
        IF NOT (NEW."decidedAlone" AND OLD."matchStatus" = 'PROPOSED' AND NEW."matchStatus" = 'APPROVED') THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: what a match says never changes';
        END IF;
        IF NOT erp_bank_one_person_allowed(NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_BANK_SELF_APPROVAL: two people prepare and approve a bank match here';
        END IF;
    END IF;
    IF NEW."unmatchedAlone" IS DISTINCT FROM OLD."unmatchedAlone" THEN
        IF NOT (NEW."unmatchedAlone" AND OLD."matchStatus" = 'UNMATCH_REQUESTED' AND NEW."matchStatus" = 'UNMATCHED') THEN
            RAISE EXCEPTION 'ERP_BANK_MATCH_FIXED: what a match says never changes';
        END IF;
        IF NOT erp_bank_one_person_allowed(NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_BANK_SELF_APPROVAL: two people undo a bank match here';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_match_alone_guard ON "ErpBankMatch";
CREATE TRIGGER erp_bank_match_alone_guard BEFORE INSERT OR UPDATE ON "ErpBankMatch"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_match_alone_guard();

-- Only the reversal of a bank match's own journal may be one person's, under
-- the same setting. Every other restricted journal still takes two people.
-- The mark is given as the reversal is drafted; `erp_journal_guard` freezes it.
CREATE OR REPLACE FUNCTION erp_journal_alone_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "ErpSourceEvent" s
         WHERE s."journalId" = NEW."reversesJournalId" AND s."tenantId" = NEW."tenantId" AND s."sourceSystem" = 'ERP_BANK') THEN
        RAISE EXCEPTION 'ERP_JOURNAL_SELF_APPROVAL: only a bank match is undone by one person';
    END IF;
    IF NOT erp_bank_one_person_allowed(NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_JOURNAL_SELF_APPROVAL: a restricted journal is posted by somebody other than its drafter';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_journal_alone_guard ON "ErpJournal";
CREATE TRIGGER erp_journal_alone_guard BEFORE INSERT ON "ErpJournal"
    FOR EACH ROW WHEN (NEW."approvedAlone") EXECUTE FUNCTION erp_journal_alone_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBankApprovalSetting" TO app_user;
        REVOKE DELETE ON "ErpBankApprovalSetting" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBankApprovalSetting']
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
