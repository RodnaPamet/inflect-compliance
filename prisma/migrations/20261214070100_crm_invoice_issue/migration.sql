-- Inflect Business P07.3: issuing an invoice intent through an accounting
-- connection, and reconciling an attempt whose outcome is unknown.
--
-- An ISSUE ATTEMPT is written, and committed, BEFORE CRM sends anything to the
-- book: its number, the contract, the SHA-256 of the request body, the bounded
-- tag sent with it (`inflect:<…>`), who started it and when. Only then is the
-- request sent. It settles ACCEPTED (the book named the invoice and CRM read
-- it back with the intent's currency and gross), REFUSED (the book answered
-- that it did not create one), NOT_SENT (the request never left), or UNKNOWN
-- (anything else: a timeout, an answer CRM could not read, an invoice it could
-- not confirm). An UNKNOWN attempt blocks every further attempt, and every
-- other way of invoicing the intent, until finance reconciles it against the
-- book: linked to the invoice found there (RESOLVED_LINKED), or shown not to
-- be there by a search of the book (RESOLVED_NOT_ISSUED).
--
-- The first attempt takes the intent QUEUED -> ISSUING and fixes its issuer as
-- the connection: from then on no handoff includes it and no reference is
-- attached by hand, so a manual export or a switch of route cannot invoice it
-- a second time. ACCEPTED or RESOLVED_LINKED makes the book's invoice the
-- intent's effective reference (a PROVIDER link) and the intent LINKED.
--
-- The synthetic test company's BOOK (FIXTURE connections only) is kept in
-- CrmAccountingFixtureInvoice, written once per invoice it "issues", so a test
-- can show what the book holds after a dropped reply. No real provider is
-- contacted, and a CHECK of P07.2 admits writes on the synthetic company only.
--
-- Additive for every existing row: two tables, five nullable columns, wider
-- CHECKs and guards that accept every row P07.1 and P07.2 wrote (no workspace
-- in production holds CRM).

CREATE TYPE "CrmInvoiceAttemptState" AS ENUM ('DISPATCHING', 'ACCEPTED', 'REFUSED', 'NOT_SENT', 'UNKNOWN', 'RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED');

ALTER TABLE "CrmInvoiceIntent" ADD COLUMN     "issuerConnectionId" TEXT;

ALTER TABLE "CrmInvoiceIntentEvent" ADD COLUMN     "attemptId" TEXT;

ALTER TABLE "CrmInvoiceLink" ADD COLUMN     "attemptId" TEXT,
ADD COLUMN     "connectionId" TEXT,
ADD COLUMN     "providerInvoiceId" TEXT;

CREATE TABLE "CrmInvoiceAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "attemptReference" TEXT NOT NULL,
    "state" "CrmInvoiceAttemptState" NOT NULL DEFAULT 'DISPATCHING',
    "outcomeCode" TEXT,
    "answerStatus" INTEGER,
    "providerInvoiceId" TEXT,
    "providerInvoiceNumber" TEXT,
    "linkId" TEXT,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "startedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionReasonCode" TEXT,
    "attemptNote" TEXT,
    "bookCheckedAt" TIMESTAMP(3),
    "resolveCommandId" TEXT,
    "resolveCommandFingerprint" TEXT,

    CONSTRAINT "CrmInvoiceAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmAccountingFixtureInvoice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "bookInvoiceId" TEXT NOT NULL,
    "bookNumber" INTEGER NOT NULL,
    "bookCustomerId" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "vatMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "tagsJson" JSONB NOT NULL,
    "invoicedOn" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAccountingFixtureInvoice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmInvoiceAttempt_tenantId_connectionId_state_idx" ON "CrmInvoiceAttempt"("tenantId", "connectionId", "state");

CREATE INDEX "CrmInvoiceAttempt_tenantId_state_dispatchedAt_idx" ON "CrmInvoiceAttempt"("tenantId", "state", "dispatchedAt");

CREATE UNIQUE INDEX "CrmInvoiceAttempt_tenantId_id_key" ON "CrmInvoiceAttempt"("tenantId", "id");

CREATE UNIQUE INDEX "CrmInvoiceAttempt_tenantId_commandId_key" ON "CrmInvoiceAttempt"("tenantId", "commandId");

CREATE UNIQUE INDEX "CrmInvoiceAttempt_tenantId_resolveCommandId_key" ON "CrmInvoiceAttempt"("tenantId", "resolveCommandId");

CREATE UNIQUE INDEX "CrmInvoiceAttempt_tenantId_intentId_attemptNumber_key" ON "CrmInvoiceAttempt"("tenantId", "intentId", "attemptNumber");

CREATE UNIQUE INDEX "CrmInvoiceAttempt_tenantId_attemptReference_key" ON "CrmInvoiceAttempt"("tenantId", "attemptReference");

CREATE INDEX "CrmAccountingFixtureInvoice_tenantId_connectionId_createdAt_idx" ON "CrmAccountingFixtureInvoice"("tenantId", "connectionId", "createdAt");

CREATE UNIQUE INDEX "CrmAccountingFixtureInvoice_tenantId_id_key" ON "CrmAccountingFixtureInvoice"("tenantId", "id");

CREATE UNIQUE INDEX "CrmAccountingFixtureInvoice_tenantId_connectionId_bookInvoi_key" ON "CrmAccountingFixtureInvoice"("tenantId", "connectionId", "bookInvoiceId");

CREATE UNIQUE INDEX "CrmAccountingFixtureInvoice_tenantId_connectionId_bookNumbe_key" ON "CrmAccountingFixtureInvoice"("tenantId", "connectionId", "bookNumber");

ALTER TABLE "CrmInvoiceAttempt" ADD CONSTRAINT "CrmInvoiceAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceAttempt" ADD CONSTRAINT "CrmInvoiceAttempt_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceAttempt" ADD CONSTRAINT "CrmInvoiceAttempt_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmAccountingConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmAccountingFixtureInvoice" ADD CONSTRAINT "CrmAccountingFixtureInvoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmAccountingFixtureInvoice" ADD CONSTRAINT "CrmAccountingFixtureInvoice_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmAccountingConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── One open attempt, one issued invoice, one link per attempt ────────────
-- While an attempt is being sent or its outcome is unknown, no other attempt
-- of its intent starts; at most one attempt of an intent ever issued; and an
-- attempt makes at most one link.
CREATE UNIQUE INDEX "CrmInvoiceAttempt_one_open_per_intent"
    ON "CrmInvoiceAttempt"("tenantId", "intentId")
    WHERE "state" IN ('DISPATCHING', 'UNKNOWN');
CREATE UNIQUE INDEX "CrmInvoiceAttempt_one_issued_per_intent"
    ON "CrmInvoiceAttempt"("tenantId", "intentId")
    WHERE "state" IN ('ACCEPTED', 'RESOLVED_LINKED');
CREATE UNIQUE INDEX "CrmInvoiceLink_one_per_attempt"
    ON "CrmInvoiceLink"("tenantId", "attemptId")
    WHERE "attemptId" IS NOT NULL;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- The intent: as in P07.1, plus the CONNECTION issuer, which names its
-- connection (exactly then). HANDED_OFF and IN_REVIEW are MANUAL's; ISSUING is
-- the connection's; LINKED is either's.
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
        AND ("issuer" IS NULL OR "issuer" IN ('MANUAL', 'CONNECTION'))
        AND (("issuer" IS NULL) = ("issuerLockedAt" IS NULL))
        AND (("status" IN ('QUEUED', 'HELD')) = ("issuer" IS NULL))
        AND (("issuer" IS NOT DISTINCT FROM 'CONNECTION') = ("issuerConnectionId" IS NOT NULL))
        AND ("status" NOT IN ('HANDED_OFF', 'IN_REVIEW') OR "issuer" = 'MANUAL')
        AND ("status" <> 'ISSUING' OR "issuer" = 'CONNECTION')
    );

-- As in P07.1, plus: ISSUE_STARTED takes a queued intent to ISSUING and names
-- the attempt that started; a LINKED step from ISSUING names the attempt that
-- issued (or was reconciled to) the invoice. No other step names an attempt.
ALTER TABLE "CrmInvoiceIntentEvent" DROP CONSTRAINT "CrmInvoiceIntentEvent_shape";
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (
            ("kind" = 'OFFERED' AND "fromStatus" IS NULL AND "toStatus" = 'QUEUED' AND "toVersion" = 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'HELD' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HELD' AND "toVersion" > 1
                AND "reasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'RELEASED' AND "fromStatus" = 'HELD' AND "toStatus" = 'QUEUED' AND "toVersion" > 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'HANDED_OFF' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HANDED_OFF' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NOT NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'ISSUE_STARTED' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'ISSUING' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NOT NULL)
            OR ("kind" = 'LINKED' AND "fromStatus" IN ('HANDED_OFF', 'ISSUING') AND "toStatus" = 'LINKED' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NULL AND "linkId" IS NOT NULL
                AND (("fromStatus" = 'ISSUING') = ("attemptId" IS NOT NULL)))
            OR ("kind" = 'REVIEW_OPENED' AND "fromStatus" IN ('HANDED_OFF', 'LINKED') AND "toStatus" = 'IN_REVIEW'
                AND "toVersion" > 1 AND "reasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
            OR ("kind" = 'REVIEW_RESOLVED' AND "fromStatus" = 'IN_REVIEW' AND "toStatus" IN ('LINKED', 'HANDED_OFF')
                AND "toVersion" > 1
                AND "reasonCode" IN ('PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
        )
    );

-- As in P07.1, plus the exclusion of an intent being issued through a
-- connection.
ALTER TABLE "CrmInvoiceHandoffRow" DROP CONSTRAINT "CrmInvoiceHandoffRow_shape";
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
                AND "exclusionCode" IN ('NOT_FOUND', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW', 'NEEDS_REVIEW')
                AND (("exclusionCode" = 'NOT_FOUND') = ("intentId" IS NULL))
                AND "quoteNumber" IS NULL AND "revisionNumber" IS NULL AND "currency" IS NULL
                AND "netMinor" IS NULL AND "taxMinor" IS NULL AND "grossMinor" IS NULL
                AND "contentHash" IS NULL AND "orderReference" IS NULL)
        )
    );

-- As in P07.1 for a MANUAL link. A PROVIDER link names its connection, its
-- attempt and the book's numeric invoice id, keyed as the connection's own
-- issuer (`connection:<id>`, which no folded manual issuer can equal: those
-- keep letters and digits only) and the id; it is recorded effective, never
-- reviewed.
ALTER TABLE "CrmInvoiceLink" DROP CONSTRAINT "CrmInvoiceLink_shape";
ALTER TABLE "CrmInvoiceLink" ADD CONSTRAINT "CrmInvoiceLink_shape"
    CHECK (
        "linkSource" IN ('MANUAL', 'PROVIDER')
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
        AND (("linkSource" = 'PROVIDER') = ("connectionId" IS NOT NULL))
        AND (("linkSource" = 'PROVIDER') = ("attemptId" IS NOT NULL))
        AND (("linkSource" = 'PROVIDER') = ("providerInvoiceId" IS NOT NULL))
        AND ("linkSource" <> 'PROVIDER'
             OR ("providerInvoiceId" ~ '^[0-9]{1,18}$'
                 AND "externalIssuerKey" = 'connection:' || "connectionId"
                 AND "externalReferenceKey" = "providerInvoiceId"
                 AND "state" = 'EFFECTIVE'
                 AND "reviewReasonCode" IS NULL))
    );

-- An attempt: its contract, the request's hash, its tag and its command; a
-- settled outcome with its time; ACCEPTED and RESOLVED_LINKED name the book's
-- invoice and the link they made; REFUSED, NOT_SENT and UNKNOWN name why; a
-- reconciliation carries who, when, a closed reason, when the book was read
-- and its command (a reason OTHER, or a match CRM did not find tagged, needs
-- finance's note), and only a reconciliation carries a note.
ALTER TABLE "CrmInvoiceAttempt" ADD CONSTRAINT "CrmInvoiceAttempt_shape"
    CHECK (
        "attemptNumber" >= 1
        AND "contractVersion" ~ '^crm-invoice-issue/[0-9]{1,4}$'
        AND "requestHash" ~ '^[0-9a-f]{64}$'
        AND "attemptReference" ~ '^inflect:[a-z0-9]{8,40}$'
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "version" >= 1
        AND ("outcomeCode" IS NULL OR "outcomeCode" ~ '^[A-Z][A-Z_]{1,39}$')
        AND ("answerStatus" IS NULL OR "answerStatus" BETWEEN 100 AND 599)
        AND ("providerInvoiceId" IS NULL OR "providerInvoiceId" ~ '^[0-9]{1,18}$')
        AND ("providerInvoiceNumber" IS NULL OR "providerInvoiceNumber" ~ '^[^[:cntrl:]]{1,64}$')
        AND (("state" = 'DISPATCHING') = ("answeredAt" IS NULL))
        AND ("state" <> 'DISPATCHING'
             OR ("outcomeCode" IS NULL AND "answerStatus" IS NULL AND "providerInvoiceId" IS NULL
                 AND "providerInvoiceNumber" IS NULL))
        AND (("state" IN ('ACCEPTED', 'RESOLVED_LINKED')) = ("linkId" IS NOT NULL))
        AND ("state" NOT IN ('ACCEPTED', 'RESOLVED_LINKED') OR "providerInvoiceId" IS NOT NULL)
        AND ("state" <> 'ACCEPTED' OR "outcomeCode" IS NULL)
        AND ("state" NOT IN ('REFUSED', 'NOT_SENT', 'UNKNOWN') OR "outcomeCode" IS NOT NULL)
        AND ("state" <> 'NOT_SENT' OR ("answerStatus" IS NULL AND "providerInvoiceId" IS NULL))
        AND (("state" IN ('RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED')) = ("resolvedAt" IS NOT NULL))
        AND (("resolvedAt" IS NULL) = ("resolvedByUserId" IS NULL))
        AND (("resolvedAt" IS NULL) = ("resolutionReasonCode" IS NULL))
        AND (("resolvedAt" IS NULL) = ("bookCheckedAt" IS NULL))
        AND (("resolvedAt" IS NULL) = ("resolveCommandId" IS NULL))
        AND (("resolvedAt" IS NULL) = ("resolveCommandFingerprint" IS NULL))
        AND ("resolveCommandFingerprint" IS NULL OR "resolveCommandFingerprint" ~ '^[0-9a-f]{64}$')
        AND ("state" <> 'RESOLVED_LINKED' OR "resolutionReasonCode" IN ('TAGGED_IN_BOOK', 'MATCHED_IN_BOOK'))
        AND ("state" <> 'RESOLVED_NOT_ISSUED' OR "resolutionReasonCode" IN ('NOT_IN_BOOK', 'OTHER'))
        AND ("resolutionReasonCode" IS NULL OR "resolutionReasonCode" NOT IN ('MATCHED_IN_BOOK', 'OTHER')
             OR "attemptNote" IS NOT NULL)
        AND ("attemptNote" IS NULL OR "resolvedAt" IS NOT NULL)
    );

-- The synthetic book's invoice: numeric ids, a positive number, its currency,
-- amounts that add up, 1 to 500 items, its tags and its date.
ALTER TABLE "CrmAccountingFixtureInvoice" ADD CONSTRAINT "CrmAccountingFixtureInvoice_shape"
    CHECK (
        "bookInvoiceId" ~ '^[0-9]{1,18}$'
        AND "bookNumber" >= 1
        AND "bookCustomerId" ~ '^[0-9]{1,18}$'
        AND "currencyCode" ~ '^[A-Z]{3}$'
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "vatMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "vatMinor"
        AND "itemCount" BETWEEN 1 AND 500
        AND jsonb_typeof("tagsJson") = 'array'
        AND "invoicedOn" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    );

-- ─── The intent: its issuer is fixed, and issuing is backed by an attempt ───
-- As in P07.1, plus: the issuer's connection is set with the issuer and fixed
-- with it; QUEUED -> ISSUING is backed by an attempt being sent on that
-- connection, and ISSUING -> LINKED (like every move to LINKED) by one
-- effective reference and no open review.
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
        IF (to_jsonb(NEW) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt' - 'issuer' - 'issuerLockedAt' - 'issuerConnectionId')
           IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'holdReasonCode' - 'version' - 'updatedAt' - 'issuer' - 'issuerLockedAt' - 'issuerConnectionId') THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_FROZEN: an invoice intent''s terms are never changed';
        END IF;
        IF OLD."issuer" IS NOT NULL
           AND (NEW."issuer" IS DISTINCT FROM OLD."issuer" OR NEW."issuerLockedAt" IS DISTINCT FROM OLD."issuerLockedAt"
                OR NEW."issuerConnectionId" IS DISTINCT FROM OLD."issuerConnectionId") THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_ISSUER_LOCKED: an invoice intent''s issuer is fixed once finance takes it';
        END IF;
        IF NEW."status" IS DISTINCT FROM OLD."status" OR NEW."holdReasonCode" IS DISTINCT FROM OLD."holdReasonCode"
           OR NEW."version" IS DISTINCT FROM OLD."version" OR NEW."issuer" IS DISTINCT FROM OLD."issuer"
           OR NEW."issuerConnectionId" IS DISTINCT FROM OLD."issuerConnectionId" THEN
            IF NEW."status" = OLD."status" OR NEW."version" <> OLD."version" + 1 THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_STEP: every step moves the status and the version by one';
            END IF;
            IF (OLD."status"::text, NEW."status"::text) NOT IN (
                ('QUEUED', 'HELD'), ('HELD', 'QUEUED'),
                ('QUEUED', 'HANDED_OFF'),
                ('QUEUED', 'ISSUING'),
                ('HANDED_OFF', 'LINKED'), ('ISSUING', 'LINKED'),
                ('HANDED_OFF', 'IN_REVIEW'), ('LINKED', 'IN_REVIEW'),
                ('IN_REVIEW', 'LINKED'), ('IN_REVIEW', 'HANDED_OFF')) THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_STEP: an invoice intent does not take that step';
            END IF;
            IF OLD."status"::text = 'QUEUED' AND NEW."status"::text = 'HANDED_OFF'
               AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceHandoffRow"
                                WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."id" AND "outcome" = 'INCLUDED') THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_HANDOFF: an intent is handed off only by a handoff that includes it';
            END IF;
            IF OLD."status"::text = 'QUEUED' AND NEW."status"::text = 'ISSUING'
               AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                                WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."id"
                                  AND "connectionId" = NEW."issuerConnectionId" AND "state" = 'DISPATCHING') THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_ISSUE: an intent is issued only by an attempt being sent on its connection';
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
       OR NEW."issuer" IS NOT NULL OR NEW."issuerLockedAt" IS NOT NULL OR NEW."issuerConnectionId" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_FRESH: an invoice intent starts queued at version 1, with no issuer';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── An event names the attempt behind its step ────────────────────────────
-- As in P07.1, plus: ISSUE_STARTED names an attempt of the intent being sent,
-- and a LINKED step from ISSUING the intent's attempt that made that link.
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
    IF NEW."kind" = 'ISSUE_STARTED'
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."attemptId"
                          AND "intentId" = NEW."intentId" AND "state" = 'DISPATCHING') THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_STEP: an issue step names an attempt of the intent being sent';
    END IF;
    IF NEW."kind" = 'LINKED' AND NEW."attemptId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."attemptId" AND "intentId" = NEW."intentId"
                          AND "linkId" = NEW."linkId" AND "state" IN ('ACCEPTED', 'RESOLVED_LINKED')) THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_EVENT_STEP: a link step from issuing names the attempt that made the link';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── A reference matches the intent's issuer ───────────────────────────────
-- As in P07.1, plus: a MANUAL reference is attached only to an intent whose
-- issuer is MANUAL (never to one issued through a connection, so switching
-- route cannot invoice it twice), and a PROVIDER reference only to an intent
-- being issued on that connection, by one of its own attempts still being sent
-- or unknown, naming the invoice id that attempt was told (if any). A PROVIDER
-- reference never moves.
CREATE OR REPLACE FUNCTION crm_invoice_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state"::text NOT IN ('EFFECTIVE', 'IN_REVIEW')
           OR (NEW."state"::text = 'IN_REVIEW') <> (NEW."reviewReasonCode" IS NOT NULL)
           OR NEW."settledAt" IS NOT NULL OR NEW."supersededByLinkId" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_FRESH: a reference is recorded effective, or in review with its reason';
        END IF;
        IF NEW."linkSource" = 'PROVIDER' THEN
            IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                              AND "status"::text = 'ISSUING' AND "issuer" = 'CONNECTION'
                              AND "issuerConnectionId" = NEW."connectionId") THEN
                RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT: a book''s invoice is linked only to an intent being issued on that connection';
            END IF;
            IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."attemptId"
                              AND "intentId" = NEW."intentId" AND "connectionId" = NEW."connectionId"
                              AND "state"::text IN ('DISPATCHING', 'UNKNOWN')
                              AND ("providerInvoiceId" IS NULL OR "providerInvoiceId" = NEW."providerInvoiceId")) THEN
                RAISE EXCEPTION 'CRM_INVOICE_LINK_ATTEMPT: a book''s invoice is linked by the intent''s own attempt, as the book named it';
            END IF;
            RETURN NEW;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                          AND "status"::text IN ('HANDED_OFF', 'LINKED') AND "issuer" = 'MANUAL') THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT: a reference is recorded by hand only on a handed-off or linked intent issued by hand';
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
        IF OLD."linkSource" = 'PROVIDER' THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_STEP: a book''s invoice linked by an issue attempt stays linked';
        END IF;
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

-- ─── An attempt is written before it is sent, and settles once ─────────────
-- Written DISPATCHING at version 1 with nothing settled, numbered after its
-- intent's last attempt, on a connection in use with writes on, for an intent
-- still queued with no issuer (the same transaction then takes it to ISSUING)
-- or already being issued on that connection. Afterwards it moves only from
-- DISPATCHING to a settled state, or from UNKNOWN to a reconciliation, the
-- version rising by one each time, keeping what the book answered: an invoice
-- id once named, the answer's code, status and time. ACCEPTED and
-- RESOLVED_LINKED name the effective link this attempt made for the book's
-- invoice. The one other admitted update is a key-rotation sweep re-wrapping
-- the note.
CREATE OR REPLACE FUNCTION crm_invoice_attempt_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    it record;
    last_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state"::text <> 'DISPATCHING' OR NEW."version" <> 1 OR NEW."linkId" IS NOT NULL
           OR NEW."resolvedAt" IS NOT NULL OR NEW."attemptNote" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_FRESH: an attempt is written being sent, at version 1, with nothing settled';
        END IF;
        SELECT "status", "issuer", "issuerConnectionId" INTO it
          FROM "CrmInvoiceIntent" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId";
        IF NOT FOUND
           OR NOT ((it."status"::text = 'QUEUED' AND it."issuer" IS NULL)
                   OR (it."status"::text = 'ISSUING' AND it."issuer" = 'CONNECTION'
                       AND it."issuerConnectionId" = NEW."connectionId")) THEN
            RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_INTENT: an attempt issues a queued intent, or one already being issued on its connection';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmAccountingConnection"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId"
                          AND "writesEnabled" AND "disabledAt" IS NULL) THEN
            RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_WRITES_OFF: an attempt is sent only on a connection in use with writes on';
        END IF;
        SELECT coalesce(max("attemptNumber"), 0) INTO last_number
          FROM "CrmInvoiceAttempt" WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."intentId";
        IF NEW."attemptNumber" <> last_number + 1 THEN
            RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_NUMBER: an attempt is numbered after its intent''s last attempt';
        END IF;
        RETURN NEW;
    END IF;

    IF (to_jsonb(NEW) - 'state' - 'outcomeCode' - 'answerStatus' - 'providerInvoiceId' - 'providerInvoiceNumber'
            - 'linkId' - 'answeredAt' - 'version' - 'resolvedByUserId' - 'resolvedAt' - 'resolutionReasonCode'
            - 'attemptNote' - 'bookCheckedAt' - 'resolveCommandId' - 'resolveCommandFingerprint')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'state' - 'outcomeCode' - 'answerStatus' - 'providerInvoiceId' - 'providerInvoiceNumber'
            - 'linkId' - 'answeredAt' - 'version' - 'resolvedByUserId' - 'resolvedAt' - 'resolutionReasonCode'
            - 'attemptNote' - 'bookCheckedAt' - 'resolveCommandId' - 'resolveCommandFingerprint') THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_FROZEN: an attempt''s request is never changed';
    END IF;
    IF NEW."state" = OLD."state" THEN
        IF (to_jsonb(NEW) - 'attemptNote') IS DISTINCT FROM (to_jsonb(OLD) - 'attemptNote')
           OR (NEW."attemptNote" IS DISTINCT FROM OLD."attemptNote"
               AND NOT (OLD."attemptNote" ~ '^v[12]:' AND NEW."attemptNote" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_STEP: a settled attempt is never changed';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT ((OLD."state"::text = 'DISPATCHING' AND NEW."state"::text IN ('ACCEPTED', 'REFUSED', 'NOT_SENT', 'UNKNOWN'))
            OR (OLD."state"::text = 'UNKNOWN' AND NEW."state"::text IN ('RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED'))) THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_STEP: an attempt does not take that step';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_STEP: every step moves the version by one';
    END IF;
    IF (OLD."providerInvoiceId" IS NOT NULL AND NEW."providerInvoiceId" IS DISTINCT FROM OLD."providerInvoiceId")
       OR (OLD."providerInvoiceNumber" IS NOT NULL AND NEW."providerInvoiceNumber" IS DISTINCT FROM OLD."providerInvoiceNumber") THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_STEP: an invoice the book named is never renamed';
    END IF;
    IF OLD."state"::text = 'UNKNOWN'
       AND (NEW."outcomeCode" IS DISTINCT FROM OLD."outcomeCode" OR NEW."answerStatus" IS DISTINCT FROM OLD."answerStatus"
            OR NEW."answeredAt" IS DISTINCT FROM OLD."answeredAt") THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_STEP: a reconciliation keeps what the book answered';
    END IF;
    IF NEW."state"::text IN ('ACCEPTED', 'RESOLVED_LINKED')
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId" AND "intentId" = NEW."intentId"
                          AND "attemptId" = NEW."id" AND "connectionId" = NEW."connectionId"
                          AND "linkSource" = 'PROVIDER' AND "state" = 'EFFECTIVE'
                          AND "providerInvoiceId" = NEW."providerInvoiceId") THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_LINK: an attempt that issued names the effective link it made for the book''s invoice';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_attempt_guard ON "CrmInvoiceAttempt";
CREATE TRIGGER crm_invoice_attempt_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceAttempt"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_attempt_guard();

-- ─── The synthetic book is the test company's alone, and is written once ───
CREATE OR REPLACE FUNCTION crm_accounting_fixture_invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_FIXTURE_INVOICE_WRITTEN_ONCE: the synthetic book''s invoice is never changed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmAccountingConnection"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId" AND "provider" = 'FIXTURE') THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_FIXTURE_INVOICE_BOOK: only the synthetic test company keeps a book here';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_accounting_fixture_invoice_guard ON "CrmAccountingFixtureInvoice";
CREATE TRIGGER crm_accounting_fixture_invoice_guard
    BEFORE INSERT OR UPDATE ON "CrmAccountingFixtureInvoice"
    FOR EACH ROW EXECUTE FUNCTION crm_accounting_fixture_invoice_guard();

-- Neither is deleted by the application; the synthetic book is not updated
-- either. A tenant purge, run by the owning role in the order of the live
-- foreign keys, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceAttempt" TO app_user;
        REVOKE DELETE ON "CrmInvoiceAttempt" FROM app_user;
        GRANT SELECT, INSERT ON "CrmAccountingFixtureInvoice" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmAccountingFixtureInvoice" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P07.2's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmInvoiceAttempt', 'CrmAccountingFixtureInvoice'] LOOP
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
