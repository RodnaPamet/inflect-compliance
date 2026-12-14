-- Inflect Business P06.2: control a quote revision's approval.
--
-- A revision moves through its steps only by a decision: submitted (to
-- PENDING_APPROVAL, or straight to APPROVED within the workspace's limits),
-- approved or returned, presented, accepted or declined, expired. Each
-- decision is a row written once, numbered per revision, naming the content
-- hash it was made on. The database holds the rules a usecase could forget:
-- a decision must name the revision's own hash and current status, follow
-- the last applied step, and an approval is never the revision's author's or
-- its deal owner's; a revision's status moves (supersession apart) only to
-- what its newest decision names.
--
-- Additive: two enums, one table, two settings columns with defaults, and a
-- replaced trigger function on `CrmQuoteRevision` whose only new refusal is a
-- status move without its decision (nothing outside CRM writes the table,
-- and no workspace in production holds CRM).

-- CreateEnum
CREATE TYPE "CrmQuoteDecisionAction" AS ENUM ('SUBMIT', 'APPROVE', 'RETURN', 'PRESENT', 'ACCEPT', 'DECLINE', 'EXPIRE');

-- CreateEnum
CREATE TYPE "CrmQuoteAcceptanceMethod" AS ENUM ('SIGNED_DOCUMENT', 'EMAIL', 'PURCHASE_ORDER', 'VERBAL', 'OTHER');

-- AlterTable
ALTER TABLE "CrmQuoteSettings" ADD COLUMN     "approvalDiscountBp" INTEGER NOT NULL DEFAULT 1000,
ADD COLUMN     "approvalForCustomLines" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "CrmQuoteSettings" ADD CONSTRAINT "CrmQuoteSettings_approval_discount_range"
    CHECK ("approvalDiscountBp" BETWEEN 0 AND 10000);

-- CreateTable
CREATE TABLE "CrmQuoteDecision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "decisionNumber" INTEGER NOT NULL,
    "action" "CrmQuoteDecisionAction" NOT NULL,
    "fromStatus" "CrmQuoteRevisionStatus" NOT NULL,
    "toStatus" "CrmQuoteRevisionStatus" NOT NULL,
    "contentHash" TEXT NOT NULL,
    "policyJson" JSONB,
    "reasonCode" TEXT,
    "decisionNote" TEXT,
    "acceptanceMethod" "CrmQuoteAcceptanceMethod",
    "customerAcceptedAt" TIMESTAMP(3),
    "signatoryName" TEXT,
    "acceptanceReference" TEXT,
    "actorUserId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmQuoteDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmQuoteDecision_tenantId_quoteId_idx" ON "CrmQuoteDecision"("tenantId", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDecision_tenantId_id_key" ON "CrmQuoteDecision"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDecision_tenantId_commandId_key" ON "CrmQuoteDecision"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmQuoteDecision_tenantId_revisionId_decisionNumber_key" ON "CrmQuoteDecision"("tenantId", "revisionId", "decisionNumber");

-- AddForeignKey
ALTER TABLE "CrmQuoteDecision" ADD CONSTRAINT "CrmQuoteDecision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDecision" ADD CONSTRAINT "CrmQuoteDecision_tenantId_quoteId_fkey" FOREIGN KEY ("tenantId", "quoteId") REFERENCES "CrmQuote"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmQuoteDecision" ADD CONSTRAINT "CrmQuoteDecision_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What each step may be ─────────────────────────────────────────────────
-- An action fixes its from and to status. A return and a decline carry a
-- reason code, a submission what the approval policy read, an approval its
-- approver; the acceptance fields belong to an acceptance alone.
ALTER TABLE "CrmQuoteDecision" ADD CONSTRAINT "CrmQuoteDecision_shape"
    CHECK (
        "decisionNumber" >= 1
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND (
               ("action" = 'SUBMIT' AND "fromStatus" = 'DRAFT' AND "toStatus" IN ('PENDING_APPROVAL', 'APPROVED') AND "policyJson" IS NOT NULL)
            OR ("action" = 'APPROVE' AND "fromStatus" = 'PENDING_APPROVAL' AND "toStatus" = 'APPROVED' AND "actorUserId" IS NOT NULL)
            OR ("action" = 'RETURN' AND "fromStatus" = 'PENDING_APPROVAL' AND "toStatus" = 'DRAFT' AND "reasonCode" IS NOT NULL)
            OR ("action" = 'PRESENT' AND "fromStatus" = 'APPROVED' AND "toStatus" = 'PRESENTED')
            OR ("action" = 'ACCEPT' AND "fromStatus" = 'PRESENTED' AND "toStatus" = 'ACCEPTED')
            OR ("action" = 'DECLINE' AND "fromStatus" = 'PRESENTED' AND "toStatus" = 'DECLINED' AND "reasonCode" IS NOT NULL)
            OR ("action" = 'EXPIRE' AND "fromStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED') AND "toStatus" = 'EXPIRED')
        )
        AND (("action" = 'ACCEPT') = ("acceptanceMethod" IS NOT NULL))
        AND (("action" = 'ACCEPT') = ("customerAcceptedAt" IS NOT NULL))
        AND ("action" = 'ACCEPT' OR ("signatoryName" IS NULL AND "acceptanceReference" IS NULL))
        AND ("reasonCode" IS NULL OR ("action" IN ('RETURN', 'DECLINE') AND "reasonCode" ~ '^[A-Z_]{2,40}$'))
        AND ("policyJson" IS NULL OR "action" = 'SUBMIT')
    );

-- ─── A decision is the revision's next step, on its own content ────────────
-- Written once. The one admitted update is a key-rotation sweep re-wrapping
-- an encrypted column (ciphertext in, `v2:` ciphertext out, every other
-- column unchanged).
CREATE OR REPLACE FUNCTION crm_quote_decision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev_quote text;
    rev_status "CrmQuoteRevisionStatus";
    rev_hash text;
    rev_author text;
    rev_number integer;
    rev_valid date;
    last_number integer;
    last_to "CrmQuoteRevisionStatus";
    quote_latest integer;
    deal_owner text;
    utc_now timestamp := (now() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'decisionNote' - 'signatoryName' - 'acceptanceReference')
           IS DISTINCT FROM (to_jsonb(OLD) - 'decisionNote' - 'signatoryName' - 'acceptanceReference')
           OR (NEW."decisionNote" IS DISTINCT FROM OLD."decisionNote"
               AND NOT (OLD."decisionNote" ~ '^v[12]:' AND NEW."decisionNote" ~ '^v2:'))
           OR (NEW."signatoryName" IS DISTINCT FROM OLD."signatoryName"
               AND NOT (OLD."signatoryName" ~ '^v[12]:' AND NEW."signatoryName" ~ '^v2:'))
           OR (NEW."acceptanceReference" IS DISTINCT FROM OLD."acceptanceReference"
               AND NOT (OLD."acceptanceReference" ~ '^v[12]:' AND NEW."acceptanceReference" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_QUOTE_DECISION_WRITTEN_ONCE: a quote decision is never changed';
        END IF;
        RETURN NEW;
    END IF;

    SELECT "quoteId", "status", "contentHash", "createdByUserId", "revisionNumber", "validUntil"
      INTO rev_quote, rev_status, rev_hash, rev_author, rev_number, rev_valid
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF rev_quote IS DISTINCT FROM NEW."quoteId" THEN
        RAISE EXCEPTION 'CRM_QUOTE_DECISION_REVISION: a decision names its revision''s own quote';
    END IF;
    IF rev_hash IS DISTINCT FROM NEW."contentHash" THEN
        RAISE EXCEPTION 'CRM_QUOTE_DECISION_HASH: a decision is made on the revision''s own content hash';
    END IF;
    IF rev_status IS DISTINCT FROM NEW."fromStatus" THEN
        RAISE EXCEPTION 'CRM_QUOTE_DECISION_STATE: the revision is %, not %', rev_status, NEW."fromStatus";
    END IF;

    SELECT "decisionNumber", "toStatus" INTO last_number, last_to
      FROM "CrmQuoteDecision"
     WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId"
     ORDER BY "decisionNumber" DESC LIMIT 1;
    IF NEW."decisionNumber" IS DISTINCT FROM COALESCE(last_number, 0) + 1
       OR (last_number IS NOT NULL AND last_to IS DISTINCT FROM rev_status) THEN
        RAISE EXCEPTION 'CRM_QUOTE_DECISION_ORDER: a decision follows the revision''s last applied step';
    END IF;

    IF NEW."action" = 'EXPIRE' THEN
        IF rev_valid >= utc_now::date THEN
            RAISE EXCEPTION 'CRM_QUOTE_DECISION_NOT_EXPIRED: the offer still stands';
        END IF;
    ELSIF rev_valid < utc_now::date THEN
        RAISE EXCEPTION 'CRM_QUOTE_EXPIRED: the offer''s last valid day has passed';
    END IF;

    IF NEW."action" = 'APPROVE' THEN
        SELECT d."ownerUserId" INTO deal_owner
          FROM "CrmQuote" q JOIN "CrmDeal" d ON d."tenantId" = q."tenantId" AND d."id" = q."dealId"
         WHERE q."tenantId" = NEW."tenantId" AND q."id" = NEW."quoteId";
        IF NEW."actorUserId" = rev_author OR NEW."actorUserId" = deal_owner THEN
            RAISE EXCEPTION 'CRM_QUOTE_SELF_APPROVAL: a revision is never approved by its author or its deal''s owner';
        END IF;
    END IF;

    IF NEW."action" = 'ACCEPT' THEN
        SELECT "latestRevision" INTO quote_latest
          FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
        IF quote_latest IS DISTINCT FROM rev_number THEN
            RAISE EXCEPTION 'CRM_QUOTE_NOT_CURRENT: only the quote''s current revision is accepted';
        END IF;
        IF NEW."customerAcceptedAt" > utc_now + interval '5 minutes'
           OR NEW."customerAcceptedAt" >= (rev_valid + 1)::timestamp THEN
            RAISE EXCEPTION 'CRM_QUOTE_ACCEPTANCE_TIME: a customer accepts within the offer''s validity, and not later than now';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_quote_decision_guard ON "CrmQuoteDecision";
CREATE TRIGGER crm_quote_decision_guard
    BEFORE INSERT OR UPDATE ON "CrmQuoteDecision"
    FOR EACH ROW EXECUTE FUNCTION crm_quote_decision_guard();

-- ─── A revision moves only by its decision ─────────────────────────────────
-- P06.1's guard, with one rule added: a status move other than supersession
-- must be exactly what the revision's newest decision names, from the status
-- it names, on the revision's own hash. Supersession stays the repricing
-- command's own step.
CREATE OR REPLACE FUNCTION crm_quote_revision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    quote_currency text;
    last_from "CrmQuoteRevisionStatus";
    last_to "CrmQuoteRevisionStatus";
    last_hash text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'CRM_QUOTE_REVISION_STATE: a revision is written as a draft';
        END IF;
        SELECT "currency" INTO quote_currency
          FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
        IF quote_currency IS DISTINCT FROM NEW."currency" THEN
            RAISE EXCEPTION 'CRM_QUOTE_REVISION_CURRENCY: a revision is priced in its quote''s currency';
        END IF;
        IF EXISTS (SELECT 1 FROM "CrmQuoteRevision"
                    WHERE "tenantId" = NEW."tenantId" AND "quoteId" = NEW."quoteId" AND "status" = 'ACCEPTED') THEN
            RAISE EXCEPTION 'CRM_QUOTE_ACCEPTED: an accepted quote takes no new revision';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'status' - 'statusChangedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'statusChangedAt') THEN
        RAISE EXCEPTION 'CRM_QUOTE_REVISION_FROZEN: a revision''s content is never changed';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
           (OLD."status" = 'DRAFT' AND NEW."status" IN ('PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('APPROVED', 'DRAFT', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'APPROVED' AND NEW."status" IN ('PRESENTED', 'SUPERSEDED', 'EXPIRED'))
        OR (OLD."status" = 'PRESENTED' AND NEW."status" IN ('ACCEPTED', 'DECLINED', 'SUPERSEDED', 'EXPIRED'))
    ) THEN
        RAISE EXCEPTION 'CRM_QUOTE_REVISION_TRANSITION: % cannot move to %', OLD."status", NEW."status";
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" AND NEW."status" <> 'SUPERSEDED' THEN
        SELECT "fromStatus", "toStatus", "contentHash" INTO last_from, last_to, last_hash
          FROM "CrmQuoteDecision"
         WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."id"
         ORDER BY "decisionNumber" DESC LIMIT 1;
        IF last_from IS DISTINCT FROM OLD."status" OR last_to IS DISTINCT FROM NEW."status"
           OR last_hash IS DISTINCT FROM OLD."contentHash" THEN
            RAISE EXCEPTION 'CRM_QUOTE_DECISION_REQUIRED: a revision moves to % only by the decision that names it', NEW."status";
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- Decisions are never deleted by the application. A tenant purge, run by the
-- owning role's referential actions, removes them with their revision.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmQuoteDecision" TO app_user;
        REVOKE DELETE ON "CrmQuoteDecision" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P06.1's tables.
ALTER TABLE "CrmQuoteDecision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CrmQuoteDecision" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CrmQuoteDecision";
CREATE POLICY tenant_isolation ON "CrmQuoteDecision"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "CrmQuoteDecision";
CREATE POLICY tenant_isolation_insert ON "CrmQuoteDecision"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "CrmQuoteDecision";
CREATE POLICY superuser_bypass ON "CrmQuoteDecision"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "CrmQuoteDecision";
CREATE POLICY module_visibility ON "CrmQuoteDecision" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
