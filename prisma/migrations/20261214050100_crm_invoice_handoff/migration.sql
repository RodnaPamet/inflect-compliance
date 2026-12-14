-- Inflect Business P07.1: CRM's manual handoff to finance's own books.
--
-- An invoice intent (P06.3b) now carries an optional order reference, given
-- with the offer and frozen with its other terms, and an ISSUER: the route
-- it is issued through, fixed the first time finance takes it and never
-- changed afterwards. P07.1 has one route, MANUAL (finance's own books, by
-- hand); a later phase adds an accounting connection, and an intent fixed to
-- one route is never sent through the other.
--
-- A HANDOFF BATCH takes queued intents to finance's books: its rows record,
-- in the order asked, which intents it took and the figures they carried, and
-- why it left the others out. An intent is taken by one handoff, ever (a
-- partial unique index), so a replay or a second handoff makes no second
-- instruction. The file finance downloads is rendered from those rows.
--
-- An INVOICE LINK is the invoice the intent became in an external book, as
-- finance recorded it by hand: the issuer there, its number there, and the
-- time that record carries. One reference is effective per intent, and a
-- reference is effective on one intent; a conflicting one waits in review,
-- one at a time, until finance confirms it (the effective one is superseded)
-- or dismisses it. Nothing is deleted.
--
-- Additive: three columns, two event columns, two enums and three tables,
-- read and written by CRM alone (no workspace in production holds CRM).
-- Nothing here issues an invoice, sends anything or contacts a book.

-- CreateEnum
CREATE TYPE "CrmInvoiceLinkState" AS ENUM ('EFFECTIVE', 'IN_REVIEW', 'DISMISSED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "CrmInvoiceHandoffRowOutcome" AS ENUM ('INCLUDED', 'EXCLUDED');

-- AlterTable
ALTER TABLE "CrmInvoiceIntent" ADD COLUMN     "issuer" TEXT,
ADD COLUMN     "issuerLockedAt" TIMESTAMP(3),
ADD COLUMN     "orderReference" TEXT;

-- AlterTable
ALTER TABLE "CrmInvoiceIntentEvent" ADD COLUMN     "batchId" TEXT,
ADD COLUMN     "linkId" TEXT;

-- CreateTable
CREATE TABLE "CrmInvoiceHandoffBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchNumber" INTEGER NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "instructionCount" INTEGER NOT NULL,
    "totalsJson" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmInvoiceHandoffBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmInvoiceHandoffRow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "requestedId" TEXT NOT NULL,
    "intentId" TEXT,
    "outcome" "CrmInvoiceHandoffRowOutcome" NOT NULL,
    "exclusionCode" TEXT,
    "quoteNumber" INTEGER,
    "revisionNumber" INTEGER,
    "currency" TEXT,
    "netMinor" INTEGER,
    "taxMinor" INTEGER,
    "grossMinor" INTEGER,
    "contentHash" TEXT,
    "orderReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmInvoiceHandoffRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmInvoiceLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "linkSource" TEXT NOT NULL,
    "externalIssuer" TEXT NOT NULL,
    "externalIssuerKey" TEXT NOT NULL,
    "externalReference" TEXT NOT NULL,
    "externalReferenceKey" TEXT NOT NULL,
    "sourceTimestamp" TIMESTAMP(3) NOT NULL,
    "state" "CrmInvoiceLinkState" NOT NULL,
    "reviewReasonCode" TEXT,
    "conflictingIntentId" TEXT,
    "linkNote" TEXT,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledByUserId" TEXT,
    "settledAt" TIMESTAMP(3),
    "settleReasonCode" TEXT,
    "supersededByLinkId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmInvoiceLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmInvoiceHandoffBatch_tenantId_createdAt_idx" ON "CrmInvoiceHandoffBatch"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceHandoffBatch_tenantId_id_key" ON "CrmInvoiceHandoffBatch"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceHandoffBatch_tenantId_batchNumber_key" ON "CrmInvoiceHandoffBatch"("tenantId", "batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceHandoffBatch_tenantId_commandId_key" ON "CrmInvoiceHandoffBatch"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmInvoiceHandoffRow_tenantId_intentId_idx" ON "CrmInvoiceHandoffRow"("tenantId", "intentId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceHandoffRow_tenantId_id_key" ON "CrmInvoiceHandoffRow"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceHandoffRow_tenantId_batchId_position_key" ON "CrmInvoiceHandoffRow"("tenantId", "batchId", "position");

-- CreateIndex
CREATE INDEX "CrmInvoiceLink_tenantId_intentId_state_idx" ON "CrmInvoiceLink"("tenantId", "intentId", "state");

-- CreateIndex
CREATE INDEX "CrmInvoiceLink_tenantId_externalReferenceKey_state_idx" ON "CrmInvoiceLink"("tenantId", "externalReferenceKey", "state");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceLink_tenantId_id_key" ON "CrmInvoiceLink"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmInvoiceLink_tenantId_commandId_key" ON "CrmInvoiceLink"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmInvoiceHandoffBatch" ADD CONSTRAINT "CrmInvoiceHandoffBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceHandoffRow" ADD CONSTRAINT "CrmInvoiceHandoffRow_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceHandoffRow" ADD CONSTRAINT "CrmInvoiceHandoffRow_tenantId_batchId_fkey" FOREIGN KEY ("tenantId", "batchId") REFERENCES "CrmInvoiceHandoffBatch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceHandoffRow" ADD CONSTRAINT "CrmInvoiceHandoffRow_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceLink" ADD CONSTRAINT "CrmInvoiceLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmInvoiceLink" ADD CONSTRAINT "CrmInvoiceLink_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- ─── One instruction per intent, one effective reference ───────────────────
-- An intent is included in one handoff, ever; it has at most one effective
-- external reference and one in review; and a reference (by its folded
-- issuer and number) is effective on one intent.
CREATE UNIQUE INDEX "CrmInvoiceHandoffRow_one_inclusion_per_intent"
    ON "CrmInvoiceHandoffRow"("tenantId", "intentId")
    WHERE "outcome" = 'INCLUDED';
CREATE UNIQUE INDEX "CrmInvoiceLink_one_effective_per_intent"
    ON "CrmInvoiceLink"("tenantId", "intentId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmInvoiceLink_one_review_per_intent"
    ON "CrmInvoiceLink"("tenantId", "intentId")
    WHERE "state" = 'IN_REVIEW';
CREATE UNIQUE INDEX "CrmInvoiceLink_reference_effective_once"
    ON "CrmInvoiceLink"("tenantId", "externalIssuerKey", "externalReferenceKey")
    WHERE "state" = 'EFFECTIVE';

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- The intent: as before, plus an order reference of up to 100 printable
-- characters, and an issuer (MANUAL) present, with its time, exactly once
-- finance has taken it (every status past QUEUED and HELD).
ALTER TABLE "CrmInvoiceIntent" DROP CONSTRAINT "CrmInvoiceIntent_shape";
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
        AND ("orderReference" IS NULL OR "orderReference" ~ '^[^[:cntrl:]]{1,100}$')
        AND ("issuer" IS NULL OR "issuer" = 'MANUAL')
        AND (("issuer" IS NULL) = ("issuerLockedAt" IS NULL))
        AND (("status" IN ('QUEUED', 'HELD')) = ("issuer" IS NULL))
    );

-- Each kind of step moves the status one way. A handoff names the batch that
-- included it; a link and a review step name the reference they recorded or
-- decided; a review names why it opened, and its decision why it closed.
ALTER TABLE "CrmInvoiceIntentEvent" DROP CONSTRAINT "CrmInvoiceIntentEvent_shape";
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (
            ("kind" = 'OFFERED' AND "fromStatus" IS NULL AND "toStatus" = 'QUEUED' AND "toVersion" = 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL)
            OR ("kind" = 'HELD' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HELD' AND "toVersion" > 1
                AND "reasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NULL)
            OR ("kind" = 'RELEASED' AND "fromStatus" = 'HELD' AND "toStatus" = 'QUEUED' AND "toVersion" > 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL)
            OR ("kind" = 'HANDED_OFF' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HANDED_OFF' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NOT NULL AND "linkId" IS NULL)
            OR ("kind" = 'LINKED' AND "fromStatus" = 'HANDED_OFF' AND "toStatus" = 'LINKED' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NULL AND "linkId" IS NOT NULL)
            OR ("kind" = 'REVIEW_OPENED' AND "fromStatus" IN ('HANDED_OFF', 'LINKED') AND "toStatus" = 'IN_REVIEW'
                AND "toVersion" > 1 AND "reasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL)
            OR ("kind" = 'REVIEW_RESOLVED' AND "fromStatus" = 'IN_REVIEW' AND "toStatus" IN ('LINKED', 'HANDED_OFF')
                AND "toVersion" > 1
                AND "reasonCode" IN ('PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL)
        )
    );

-- A handoff hands to MANUAL, takes 1 to 100 intents and names the SHA-256 of
-- its rows.
ALTER TABLE "CrmInvoiceHandoffBatch" ADD CONSTRAINT "CrmInvoiceHandoffBatch_shape"
    CHECK (
        "contractVersion" ~ '^crm-invoice-handoff/[0-9]{1,4}$'
        AND "issuer" = 'MANUAL'
        AND "batchNumber" >= 1
        AND "instructionCount" BETWEEN 1 AND 100
        AND jsonb_typeof("totalsJson") = 'array'
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
    );

-- A row is INCLUDED with its intent's figures, or EXCLUDED with a closed code
-- and no figures; only NOT_FOUND names no intent.
ALTER TABLE "CrmInvoiceHandoffRow" ADD CONSTRAINT "CrmInvoiceHandoffRow_shape"
    CHECK (
        "position" BETWEEN 1 AND 100
        AND length("requestedId") BETWEEN 1 AND 64
        AND (
            ("outcome" = 'INCLUDED' AND "intentId" IS NOT NULL AND "exclusionCode" IS NULL
                AND "quoteNumber" >= 1 AND "revisionNumber" >= 1 AND "currency" ~ '^[A-Z]{3}$'
                AND "netMinor" IS NOT NULL AND "taxMinor" IS NOT NULL AND "grossMinor" IS NOT NULL
                AND "grossMinor" = "netMinor" + "taxMinor" AND "contentHash" ~ '^[0-9a-f]{64}$')
            OR ("outcome" = 'EXCLUDED'
                AND "exclusionCode" IN ('NOT_FOUND', 'HELD', 'HANDED_OFF', 'LINKED', 'IN_REVIEW', 'NEEDS_REVIEW')
                AND (("exclusionCode" = 'NOT_FOUND') = ("intentId" IS NULL))
                AND "quoteNumber" IS NULL AND "revisionNumber" IS NULL AND "currency" IS NULL
                AND "netMinor" IS NULL AND "taxMinor" IS NULL AND "grossMinor" IS NULL
                AND "contentHash" IS NULL AND "orderReference" IS NULL)
        )
    );

-- A link is recorded by hand, with printable issuer and number and their
-- folded keys. In review it names why (and, for a reference effective on
-- another intent, that intent); dismissed or superseded it names the
-- decision; superseded it names the reference that replaced it.
ALTER TABLE "CrmInvoiceLink" ADD CONSTRAINT "CrmInvoiceLink_shape"
    CHECK (
        "linkSource" = 'MANUAL'
        AND "externalIssuer" ~ '^[^[:cntrl:]]{1,120}$'
        AND length("externalIssuerKey") BETWEEN 1 AND 120
        AND "externalReference" ~ '^[^[:cntrl:]]{1,100}$'
        AND length("externalReferenceKey") BETWEEN 1 AND 100
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("state" <> 'IN_REVIEW' OR "reviewReasonCode" IS NOT NULL)
        AND ("reviewReasonCode" IS NULL OR "reviewReasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT'))
        AND (("reviewReasonCode" IS NOT DISTINCT FROM 'REFERENCE_ON_ANOTHER_INTENT') = ("conflictingIntentId" IS NOT NULL))
        AND (("settledAt" IS NULL) = ("settledByUserId" IS NULL))
        AND (("settledAt" IS NULL) = ("settleReasonCode" IS NULL))
        AND (("state" IN ('DISMISSED', 'SUPERSEDED')) = ("settledAt" IS NOT NULL))
        AND (("state" = 'SUPERSEDED') = ("supersededByLinkId" IS NOT NULL))
        AND ("settleReasonCode" IS NULL
             OR "settleReasonCode" IN ('PRIOR_REFERENCE_WRONG', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER'))
    );

-- ─── An intent is its accepted revision's, and its terms are frozen ────────
-- As in P06.3b, plus: the order reference is a term (frozen); the issuer is
-- set once, with its time, and never changed; and each status step is one an
-- intent takes, backed by the row that justifies it: a handoff by the batch
-- row that includes the intent, LINKED by one effective reference and no
-- open review, IN_REVIEW by a reference in review, and a review closed with
-- no effective reference back to HANDED_OFF. A reference is attached only to
-- an intent already handed off, so the handoff decides the issuer (P07: an
-- instruction is locked to its original issuer).
CREATE OR REPLACE FUNCTION crm_invoice_intent_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev record;
    q record;
    deal_account text;
    doc jsonb;
    has_effective boolean;
    has_review boolean;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt' - 'issuer' - 'issuerLockedAt')
           IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt' - 'issuer' - 'issuerLockedAt') THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_FROZEN: an invoice intent''s terms are never changed';
        END IF;
        IF OLD."issuer" IS NOT NULL
           AND (NEW."issuer" IS DISTINCT FROM OLD."issuer" OR NEW."issuerLockedAt" IS DISTINCT FROM OLD."issuerLockedAt") THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_ISSUER_LOCKED: an invoice intent''s issuer is fixed once finance takes it';
        END IF;
        IF NEW."status" IS DISTINCT FROM OLD."status" OR NEW."holdReasonCode" IS DISTINCT FROM OLD."holdReasonCode"
           OR NEW."version" IS DISTINCT FROM OLD."version" OR NEW."issuer" IS DISTINCT FROM OLD."issuer" THEN
            IF NEW."status" = OLD."status" OR NEW."version" <> OLD."version" + 1 THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_STEP: every step moves the status and the version by one';
            END IF;
            IF (OLD."status"::text, NEW."status"::text) NOT IN (
                ('QUEUED', 'HELD'), ('HELD', 'QUEUED'),
                ('QUEUED', 'HANDED_OFF'),
                ('HANDED_OFF', 'LINKED'),
                ('HANDED_OFF', 'IN_REVIEW'), ('LINKED', 'IN_REVIEW'),
                ('IN_REVIEW', 'LINKED'), ('IN_REVIEW', 'HANDED_OFF')) THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_STEP: an invoice intent does not take that step';
            END IF;
            IF OLD."status"::text = 'QUEUED' AND NEW."status"::text = 'HANDED_OFF'
               AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceHandoffRow"
                                WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."id" AND "outcome" = 'INCLUDED') THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_HANDOFF: an intent is handed off only by a handoff that includes it';
            END IF;
            IF NEW."status"::text IN ('LINKED', 'IN_REVIEW') OR OLD."status"::text = 'IN_REVIEW' THEN
                SELECT coalesce(bool_or("state" = 'EFFECTIVE'), false), coalesce(bool_or("state" = 'IN_REVIEW'), false)
                  INTO has_effective, has_review
                  FROM "CrmInvoiceLink" WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."id";
                IF NEW."status"::text = 'LINKED' AND (NOT has_effective OR has_review) THEN
                    RAISE EXCEPTION 'CRM_INVOICE_INTENT_LINK: a linked intent has one effective reference and no open review';
                END IF;
                IF NEW."status"::text = 'IN_REVIEW' AND NOT has_review THEN
                    RAISE EXCEPTION 'CRM_INVOICE_INTENT_REVIEW: an intent in review has a reference in review';
                END IF;
                IF NEW."status"::text = 'HANDED_OFF' AND OLD."status"::text = 'IN_REVIEW' AND (has_effective OR has_review) THEN
                    RAISE EXCEPTION 'CRM_INVOICE_INTENT_REVIEW: a review closes to handed off only with no reference effective or in review';
                END IF;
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
    IF NEW."status" IS DISTINCT FROM 'QUEUED' OR NEW."version" <> 1 OR NEW."holdReasonCode" IS NOT NULL
       OR NEW."issuer" IS NOT NULL OR NEW."issuerLockedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_FRESH: an invoice intent starts queued at version 1, with no issuer';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── An event records the step its intent just took, once ──────────────────
-- As in P06.3b, plus: a handoff names a batch that includes the intent, and a
-- link or review step names one of the intent's own references.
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
    IF NEW."batchId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceHandoffRow"
                        WHERE "tenantId" = NEW."tenantId" AND "batchId" = NEW."batchId"
                          AND "intentId" = NEW."intentId" AND "outcome" = 'INCLUDED') THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_STEP: a handoff step names a handoff that includes the intent';
    END IF;
    IF NEW."linkId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId" AND "intentId" = NEW."intentId") THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_STEP: a link step names one of the intent''s own references';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── A handoff is written once ─────────────────────────────────────────────
-- Its batch and rows are never changed. An included row carries its intent's
-- figures and order reference, and is written while the intent is queued (the
-- same transaction then hands the intent off). When the transaction commits,
-- the batch's instruction count is the number of rows it included.
CREATE OR REPLACE FUNCTION crm_invoice_handoff_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_INVOICE_HANDOFF_WRITTEN_ONCE: a handoff is never changed';
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_handoff_batch_written_once ON "CrmInvoiceHandoffBatch";
CREATE TRIGGER crm_invoice_handoff_batch_written_once
    BEFORE UPDATE ON "CrmInvoiceHandoffBatch"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_handoff_written_once();
DROP TRIGGER IF EXISTS crm_invoice_handoff_row_written_once ON "CrmInvoiceHandoffRow";
CREATE TRIGGER crm_invoice_handoff_row_written_once
    BEFORE UPDATE ON "CrmInvoiceHandoffRow"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_handoff_written_once();

CREATE OR REPLACE FUNCTION crm_invoice_handoff_row_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    it record;
BEGIN
    IF NEW."outcome" = 'INCLUDED' THEN
        SELECT "status", "quoteNumber", "revisionNumber", "currency", "netMinor", "taxMinor", "grossMinor",
               "contentHash", "orderReference"
          INTO it
          FROM "CrmInvoiceIntent" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId";
        IF NOT FOUND OR it."status"::text <> 'QUEUED' THEN
            RAISE EXCEPTION 'CRM_INVOICE_HANDOFF_ROW: a handoff includes only a queued intent';
        END IF;
        IF it."quoteNumber" IS DISTINCT FROM NEW."quoteNumber" OR it."revisionNumber" IS DISTINCT FROM NEW."revisionNumber"
           OR it."currency" IS DISTINCT FROM NEW."currency" OR it."netMinor" IS DISTINCT FROM NEW."netMinor"
           OR it."taxMinor" IS DISTINCT FROM NEW."taxMinor" OR it."grossMinor" IS DISTINCT FROM NEW."grossMinor"
           OR it."contentHash" IS DISTINCT FROM NEW."contentHash" OR it."orderReference" IS DISTINCT FROM NEW."orderReference" THEN
            RAISE EXCEPTION 'CRM_INVOICE_HANDOFF_ROW: an included row carries its intent''s figures';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_handoff_row_guard ON "CrmInvoiceHandoffRow";
CREATE TRIGGER crm_invoice_handoff_row_guard
    BEFORE INSERT ON "CrmInvoiceHandoffRow"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_handoff_row_guard();

CREATE OR REPLACE FUNCTION crm_invoice_handoff_batch_count() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    included integer;
BEGIN
    SELECT count(*) INTO included FROM "CrmInvoiceHandoffRow"
     WHERE "tenantId" = NEW."tenantId" AND "batchId" = NEW."id" AND "outcome" = 'INCLUDED';
    IF included <> NEW."instructionCount" THEN
        RAISE EXCEPTION 'CRM_INVOICE_HANDOFF_COUNT: a handoff''s instruction count is the number of intents it included';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_handoff_batch_count ON "CrmInvoiceHandoffBatch";
CREATE CONSTRAINT TRIGGER crm_invoice_handoff_batch_count
    AFTER INSERT ON "CrmInvoiceHandoffBatch"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_handoff_batch_count();

-- ─── A link moves only by a decision, and is never rewritten ───────────────
-- It is recorded effective or in review (in review exactly when it names
-- why), undecided, on an intent already handed off or linked. Afterwards only its state and the decision's stamps move:
-- in review to effective (confirmed) or dismissed, effective to superseded by
-- another reference of the same intent; the stamps are set once. The one
-- other admitted update is a key-rotation sweep re-wrapping the note.
CREATE OR REPLACE FUNCTION crm_invoice_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state"::text NOT IN ('EFFECTIVE', 'IN_REVIEW')
           OR (NEW."state"::text = 'IN_REVIEW') <> (NEW."reviewReasonCode" IS NOT NULL)
           OR NEW."settledAt" IS NOT NULL OR NEW."supersededByLinkId" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_FRESH: a reference is recorded effective, or in review with its reason';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                          AND "status"::text IN ('HANDED_OFF', 'LINKED')) THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT: a reference is recorded on a handed-off or linked intent of its workspace';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'settledByUserId' - 'settledAt' - 'settleReasonCode' - 'supersededByLinkId' - 'linkNote')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'settledByUserId' - 'settledAt' - 'settleReasonCode' - 'supersededByLinkId' - 'linkNote')
       OR (NEW."linkNote" IS DISTINCT FROM OLD."linkNote"
           AND NOT (OLD."linkNote" ~ '^v[12]:' AND NEW."linkNote" ~ '^v2:')) THEN
        RAISE EXCEPTION 'CRM_INVOICE_LINK_FROZEN: a recorded reference is never rewritten';
    END IF;
    IF NEW."state" IS DISTINCT FROM OLD."state" THEN
        IF (OLD."state"::text, NEW."state"::text) NOT IN (('IN_REVIEW', 'EFFECTIVE'), ('IN_REVIEW', 'DISMISSED'), ('EFFECTIVE', 'SUPERSEDED')) THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_STEP: a reference does not take that step';
        END IF;
        IF NEW."state"::text = 'SUPERSEDED'
           AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."supersededByLinkId"
                              AND "intentId" = NEW."intentId" AND "id" <> NEW."id") THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_STEP: a reference is superseded by another reference of its intent';
        END IF;
    ELSIF NEW."settledByUserId" IS DISTINCT FROM OLD."settledByUserId" OR NEW."settledAt" IS DISTINCT FROM OLD."settledAt"
          OR NEW."settleReasonCode" IS DISTINCT FROM OLD."settleReasonCode"
          OR NEW."supersededByLinkId" IS DISTINCT FROM OLD."supersededByLinkId" THEN
        RAISE EXCEPTION 'CRM_INVOICE_LINK_STEP: a decision''s stamps are set once, with the step';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_link_guard ON "CrmInvoiceLink";
CREATE TRIGGER crm_invoice_link_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceLink"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_link_guard();

-- None is deleted by the application, and a handoff is not updated either. A
-- tenant purge, run by the owning role in the order of the live foreign keys,
-- removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "CrmInvoiceHandoffBatch" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmInvoiceHandoffBatch" FROM app_user;
        GRANT SELECT, INSERT ON "CrmInvoiceHandoffRow" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmInvoiceHandoffRow" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceLink" TO app_user;
        REVOKE DELETE ON "CrmInvoiceLink" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P06.3b's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmInvoiceHandoffBatch', 'CrmInvoiceHandoffRow', 'CrmInvoiceLink'] LOOP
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
