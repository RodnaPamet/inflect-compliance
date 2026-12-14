-- Inflect Business P06.3b: the finance queue. An accepted quote revision is
-- offered to finance as an invoice intent, exactly one per workspace and
-- accepted revision, which both later paths (a direct handoff, or one
-- through an order) share.
--
-- The intent copies the revision's amounts, currency and content hash and
-- names its ACCEPT decision and its stored documents; the trigger checks
-- every one against the revision, so finance's figures are the accepted
-- figures. Its terms never change afterwards: only its status (queued or
-- held for review), its hold reason and its version move, each step with an
-- event written once. Nothing here issues an invoice or sends anything.
--
-- Additive: two enums and two tables, read and written by CRM alone (no
-- workspace in production holds CRM).

-- CreateEnum
CREATE TYPE "CrmInvoiceIntentStatus" AS ENUM ('QUEUED', 'HELD');

-- CreateEnum
CREATE TYPE "CrmInvoiceIntentEventKind" AS ENUM ('OFFERED', 'HELD', 'RELEASED');


-- CreateTable
CREATE TABLE "CrmInvoiceIntent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "quoteNumber" INTEGER NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "acceptanceDecisionId" TEXT NOT NULL,
    "documentsJson" JSONB NOT NULL,
    "status" "CrmInvoiceIntentStatus" NOT NULL DEFAULT 'QUEUED',
    "holdReasonCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "offeredByUserId" TEXT NOT NULL,
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmInvoiceIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmInvoiceIntentEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "kind" "CrmInvoiceIntentEventKind" NOT NULL,
    "fromStatus" "CrmInvoiceIntentStatus",
    "toStatus" "CrmInvoiceIntentStatus" NOT NULL,
    "toVersion" INTEGER NOT NULL,
    "reasonCode" TEXT,
    "intentNote" TEXT,
    "actorUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmInvoiceIntentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmInvoiceIntent_tenantId_status_offeredAt_idx" ON "CrmInvoiceIntent"("tenantId", "status", "offeredAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceIntent_tenantId_id_key" ON "CrmInvoiceIntent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceIntent_tenantId_revisionId_key" ON "CrmInvoiceIntent"("tenantId", "revisionId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceIntentEvent_tenantId_id_key" ON "CrmInvoiceIntentEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceIntentEvent_tenantId_commandId_key" ON "CrmInvoiceIntentEvent"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceIntentEvent_tenantId_intentId_toVersion_key" ON "CrmInvoiceIntentEvent"("tenantId", "intentId", "toVersion");

-- AddForeignKey
ALTER TABLE "CrmInvoiceIntent" ADD CONSTRAINT "CrmInvoiceIntent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceIntent" ADD CONSTRAINT "CrmInvoiceIntent_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Gross is net plus tax, as on the revision; held exactly when it carries a
-- hold reason, from a closed list.
ALTER TABLE "CrmInvoiceIntent" ADD CONSTRAINT "CrmInvoiceIntent_shape"
    CHECK (
        "contractVersion" ~ '^crm-invoice-intent/[0-9]{1,4}$'
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "quoteNumber" >= 1
        AND "revisionNumber" >= 1
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "taxMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "taxMinor"
        AND jsonb_typeof("documentsJson") = 'array'
        AND "version" >= 1
        AND (("status" = 'HELD') = ("holdReasonCode" IS NOT NULL))
        AND ("holdReasonCode" IS NULL
             OR "holdReasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'))
    );

-- Each kind of step moves the status one way: an offer queues it (version
-- 1), a hold stops it with a reason, a release queues it again.
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (
            ("kind" = 'OFFERED' AND "fromStatus" IS NULL AND "toStatus" = 'QUEUED' AND "toVersion" = 1 AND "reasonCode" IS NULL)
            OR ("kind" = 'HELD' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HELD' AND "toVersion" > 1
                AND "reasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER'))
            OR ("kind" = 'RELEASED' AND "fromStatus" = 'HELD' AND "toStatus" = 'QUEUED' AND "toVersion" > 1 AND "reasonCode" IS NULL)
        )
    );

-- ─── An intent is its accepted revision's, and its terms are frozen ────────
-- On insert it names an ACCEPTED revision and copies that revision's quote,
-- number, currency, amounts and content hash, the quote's number and deal,
-- the deal's account, the revision's own ACCEPT decision and only documents
-- of the revision (with their own SHA-256); it starts queued at version 1.
-- Afterwards only the status, the hold reason and the version move, the
-- status changing and the version by one at every step.
CREATE OR REPLACE FUNCTION crm_invoice_intent_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev record;
    q record;
    deal_account text;
    doc jsonb;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt')
           IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt') THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_FROZEN: an invoice intent''s terms are never changed';
        END IF;
        IF NEW."status" IS DISTINCT FROM OLD."status" OR NEW."holdReasonCode" IS DISTINCT FROM OLD."holdReasonCode"
           OR NEW."version" IS DISTINCT FROM OLD."version" THEN
            IF NEW."status" = OLD."status" OR NEW."version" <> OLD."version" + 1 THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_STEP: every step moves the status and the version by one';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    SELECT "quoteId", "revisionNumber", "status", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash"
      INTO rev
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF NOT FOUND OR rev."status" IS DISTINCT FROM 'ACCEPTED' THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_NOT_ACCEPTED: only an accepted revision is offered to finance';
    END IF;
    IF rev."quoteId" IS DISTINCT FROM NEW."quoteId" OR rev."revisionNumber" IS DISTINCT FROM NEW."revisionNumber"
       OR rev."currency" IS DISTINCT FROM NEW."currency" OR rev."netMinor" IS DISTINCT FROM NEW."netMinor"
       OR rev."taxMinor" IS DISTINCT FROM NEW."taxMinor" OR rev."grossMinor" IS DISTINCT FROM NEW."grossMinor"
       OR rev."contentHash" IS DISTINCT FROM NEW."contentHash" THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_REVISION: an invoice intent copies its revision''s quote, number, currency, amounts and content hash';
    END IF;
    SELECT "quoteNumber", "dealId" INTO q
      FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
    SELECT "accountId" INTO deal_account
      FROM "CrmDeal" WHERE "tenantId" = NEW."tenantId" AND "id" = q."dealId";
    IF q."quoteNumber" IS DISTINCT FROM NEW."quoteNumber" OR q."dealId" IS DISTINCT FROM NEW."dealId"
       OR deal_account IS DISTINCT FROM NEW."accountId" THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_QUOTE: an invoice intent names its quote''s number and deal and the deal''s account';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmQuoteDecision"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."acceptanceDecisionId"
                      AND "revisionId" = NEW."revisionId" AND "action" = 'ACCEPT') THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_ACCEPTANCE: an invoice intent names its revision''s own ACCEPT decision';
    END IF;
    FOR doc IN SELECT value FROM jsonb_array_elements(NEW."documentsJson") LOOP
        IF NOT EXISTS (SELECT 1 FROM "CrmQuoteDocument"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = doc->>'documentId'
                          AND "revisionId" = NEW."revisionId" AND "sha256" = doc->>'sha256'
                          AND "locale"::text = doc->>'locale') THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_DOCUMENT: an invoice intent names only its revision''s own stored documents';
        END IF;
    END LOOP;
    IF NEW."status" IS DISTINCT FROM 'QUEUED' OR NEW."version" <> 1 OR NEW."holdReasonCode" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_FRESH: an invoice intent starts queued at version 1';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_intent_guard ON "CrmInvoiceIntent";
CREATE TRIGGER crm_invoice_intent_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceIntent"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_intent_guard();

-- ─── An event records the step its intent just took, once ──────────────────
-- It names the intent's status and version as they stand after the step (a
-- hold its reason too), so the history and the intent cannot disagree. The
-- one admitted update is a key-rotation sweep re-wrapping the note.
CREATE OR REPLACE FUNCTION crm_invoice_intent_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    it record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'intentNote') IS DISTINCT FROM (to_jsonb(OLD) - 'intentNote')
           OR (NEW."intentNote" IS DISTINCT FROM OLD."intentNote"
               AND NOT (OLD."intentNote" ~ '^v[12]:' AND NEW."intentNote" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_WRITTEN_ONCE: an invoice intent''s history is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "status", "version", "holdReasonCode" INTO it
      FROM "CrmInvoiceIntent" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId";
    IF NOT FOUND OR it."status" IS DISTINCT FROM NEW."toStatus" OR it."version" IS DISTINCT FROM NEW."toVersion"
       OR (NEW."kind" = 'HELD' AND it."holdReasonCode" IS DISTINCT FROM NEW."reasonCode") THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_STEP: an event names the step its intent just took';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_intent_event_guard ON "CrmInvoiceIntentEvent";
CREATE TRIGGER crm_invoice_intent_event_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceIntentEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_intent_event_guard();

-- Neither is deleted by the application. A tenant purge, run by the owning
-- role's referential actions, removes them with their revision.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceIntent" TO app_user;
        REVOKE DELETE ON "CrmInvoiceIntent" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceIntentEvent" TO app_user;
        REVOKE DELETE ON "CrmInvoiceIntentEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P06.3a's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmInvoiceIntent', 'CrmInvoiceIntentEvent'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
