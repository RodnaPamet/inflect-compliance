-- CRM's invoice intent issued by ERP (Inflect Business). ERP tells CRM, by
-- value (`crm-invoice-issued/1`), that it issued the invoice of a CRM invoice
-- request. The intent then reads as issued: a third issuer, ERP, a reference
-- of a third source, and a step from the queue to LINKED that only such a
-- reference backs. An intent finance already took (handed off, or linked) is
-- never overwritten: ERP's invoice waits in review on it.
--
-- No key, column or enum value crosses to ERP: the link carries the book's id
-- in its issuer key (`erp:<bookId>`, which no folded manual issuer can equal)
-- and the document's id in its command id (`erp-issued/<documentId>`, outside
-- the alphabet a caller's command id is held to), so the existing unique
-- (tenantId, commandId) holds one link per ERP document.
--
-- Each CHECK and function is its 20261214070100 body with the lines named in
-- the comment above it; every existing row satisfies the wider forms.

-- The ERP issuer; a linked intent of any issuer may be in review; and the
-- hold CRM itself places when ERP's invoice has other figures.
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
             OR "holdReasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER', 'ERP_FIGURES_DIFFER'))
        AND ("orderReference" IS NULL OR "orderReference" ~ '^[^[:cntrl:]]{1,100}$')
        AND ("issuer" IS NULL OR "issuer" IN ('MANUAL', 'CONNECTION', 'ERP'))
        AND (("issuer" IS NULL) = ("issuerLockedAt" IS NULL))
        AND (("status" IN ('QUEUED', 'HELD')) = ("issuer" IS NULL))
        AND (("issuer" IS NOT DISTINCT FROM 'CONNECTION') = ("issuerConnectionId" IS NOT NULL))
        AND ("status" <> 'HANDED_OFF' OR "issuer" = 'MANUAL')
        AND ("status" <> 'ISSUING' OR "issuer" = 'CONNECTION')
    );

-- LINKED from QUEUED or HELD (ERP's); the ERP review and its confirmation.
ALTER TABLE "CrmInvoiceIntentEvent" DROP CONSTRAINT "CrmInvoiceIntentEvent_shape";
ALTER TABLE "CrmInvoiceIntentEvent" ADD CONSTRAINT "CrmInvoiceIntentEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (
            ("kind" = 'OFFERED' AND "fromStatus" IS NULL AND "toStatus" = 'QUEUED' AND "toVersion" = 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'HELD' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HELD' AND "toVersion" > 1
                AND "reasonCode" IN ('PRICE_ERROR', 'TAX_ERROR', 'BUYER_DETAILS', 'DUPLICATE', 'CUSTOMER_CHANGE', 'OTHER', 'ERP_FIGURES_DIFFER')
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'RELEASED' AND "fromStatus" = 'HELD' AND "toStatus" = 'QUEUED' AND "toVersion" > 1 AND "reasonCode" IS NULL
                AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'HANDED_OFF' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'HANDED_OFF' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NOT NULL AND "linkId" IS NULL AND "attemptId" IS NULL)
            OR ("kind" = 'ISSUE_STARTED' AND "fromStatus" = 'QUEUED' AND "toStatus" = 'ISSUING' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NULL AND "linkId" IS NULL AND "attemptId" IS NOT NULL)
            OR ("kind" = 'LINKED' AND "fromStatus" IN ('QUEUED', 'HELD', 'HANDED_OFF', 'ISSUING') AND "toStatus" = 'LINKED' AND "toVersion" > 1
                AND "reasonCode" IS NULL AND "batchId" IS NULL AND "linkId" IS NOT NULL
                AND (("fromStatus" = 'ISSUING') = ("attemptId" IS NOT NULL)))
            OR ("kind" = 'REVIEW_OPENED' AND "fromStatus" IN ('HANDED_OFF', 'LINKED') AND "toStatus" = 'IN_REVIEW'
                AND "toVersion" > 1 AND "reasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT', 'ISSUED_BY_ERP')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
            OR ("kind" = 'REVIEW_RESOLVED' AND "fromStatus" = 'IN_REVIEW' AND "toStatus" IN ('LINKED', 'HANDED_OFF')
                AND "toVersion" > 1
                AND "reasonCode" IN ('PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ERP_INVOICE_STANDS', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
        )
    );

-- An ERP link: its keys and its one review reason.
ALTER TABLE "CrmInvoiceLink" DROP CONSTRAINT "CrmInvoiceLink_shape";
ALTER TABLE "CrmInvoiceLink" ADD CONSTRAINT "CrmInvoiceLink_shape"
    CHECK (
        "linkSource" IN ('MANUAL', 'PROVIDER', 'ERP')
        AND "externalIssuer" ~ '^[^[:cntrl:]]{1,120}$'
        AND length("externalIssuerKey") BETWEEN 1 AND 120
        AND "externalReference" ~ '^[^[:cntrl:]]{1,100}$'
        AND length("externalReferenceKey") BETWEEN 1 AND 100
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("state" <> 'IN_REVIEW' OR "reviewReasonCode" IS NOT NULL)
        AND ("reviewReasonCode" IS NULL OR "reviewReasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT', 'ISSUED_BY_ERP'))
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
        AND (("linkSource" = 'ERP') = ("externalIssuerKey" LIKE 'erp:%'))
        AND (("linkSource" = 'ERP') = ("commandId" LIKE 'erp-issued/%'))
        AND ("linkSource" = 'ERP' OR "reviewReasonCode" IS DISTINCT FROM 'ISSUED_BY_ERP')
        AND ("linkSource" <> 'ERP' OR "reviewReasonCode" IS NULL OR "reviewReasonCode" = 'ISSUED_BY_ERP')
    );

-- QUEUED or HELD goes to LINKED only with issuer ERP and ERP's effective link,
-- and ERP becomes the issuer in no other step.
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
                ('QUEUED', 'LINKED'), ('HELD', 'LINKED'),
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
            IF OLD."status"::text IN ('QUEUED', 'HELD') AND NEW."status"::text = 'LINKED'
               AND (NEW."issuer" IS DISTINCT FROM 'ERP'
                    OR NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                                    WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."id"
                                      AND "linkSource" = 'ERP' AND "state"::text = 'EFFECTIVE')) THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_ERP: an intent finance has not taken is linked only by the invoice ERP issued for it';
            END IF;
            IF OLD."issuer" IS NULL AND NEW."issuer" = 'ERP' AND NEW."status"::text <> 'LINKED' THEN
                RAISE EXCEPTION 'CRM_INVOICE_INTENT_ERP: ERP is an intent''s issuer only from the invoice it issued';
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

-- An ERP link is recorded effective on an intent nobody took, and in review on
-- one already handed off or linked.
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
        IF NEW."linkSource" = 'ERP' THEN
            IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                              AND ((NEW."state"::text = 'EFFECTIVE' AND "status"::text IN ('QUEUED', 'HELD'))
                                   OR (NEW."state"::text = 'IN_REVIEW' AND "status"::text IN ('HANDED_OFF', 'LINKED')))) THEN
                RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT: ERP''s invoice is linked to an intent nobody took yet, and waits in review on one already taken';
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
           AND NOT (OLD."linkNote" ~ '^v[12]:' AND (NEW."linkNote" ~ '^v2:' OR (OLD."linkNote" ~ '^v1:' AND NEW."linkNote" ~ '^v1:')))) THEN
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
