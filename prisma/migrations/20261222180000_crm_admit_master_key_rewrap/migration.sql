-- Let the master-key rotation re-wrap frozen CRM rows (Inflect Business).
--
-- The master-key sweep (`runKeyRotation` in src/app-layer/jobs/key-rotation.ts,
-- its `rewriteV1Field`) decrypts every `v1:` ciphertext under the previous
-- master key and seals it again under the current one with `encryptField`,
-- which writes `v1:` again. It does so with a raw
--     UPDATE … SET "<field>" = $1 WHERE id = $2 AND "<field>" = $3
-- through the global client, outside any tenant context.
--
-- Sixteen CRM write-once and freeze triggers admitted a change to an encrypted
-- column only when the new value starts `v2:` (the tenant-DEK sweep's re-wrap,
-- the pattern of 20261113010000_write_once_triggers_admit_the_dek_rewrap).
-- So every CRM row still sealed under the master key refused the sweep's
-- `v1:` → `v1:` re-wrap, and the rotation failed for that tenant. A
-- seventeenth, `crm_import_row_guard`, admitted no re-wrap at all once a row
-- was COMMITTED; it is the last function below.
--
-- Each of the first sixteen below is its latest definition, unchanged except
-- that every `NEW."<col>" ~ '^v2:'` arm also admits `OLD."<col>" ~ '^v1:' AND
-- NEW."<col>" ~ '^v1:'`. The surrounding `OLD."<col>" ~ '^v[12]:'` and
-- every other condition, every other column check and every refusal message
-- are byte for byte what they were. Still refused: plaintext in or out, a
-- change to any other column alongside the re-wrap, and `v2:` → `v1:` (a
-- tenant-DEK ciphertext is never put back under the master key; neither sweep
-- writes that).
--
-- No role test is added. The sweep runs on the global client outside any
-- tenant context, so it writes as the connection's role, not as `app_user`
-- (an `app_user` session with no tenant bound sees no row under RLS), and
-- none of these seventeen functions reads the role. The admission is by value
-- shape alone, as main's DEK re-wrap admission is: a value that decrypts is
-- what the sweep checks before it writes, and a write by any role that merely
-- looks like ciphertext gains nothing, because the column's reader decrypts it.
--
-- Triggers already name these functions, so CREATE OR REPLACE is the whole
-- change. Forward-only; the rollback is re-applying the previous bodies.

-- crm_timeline_event_append_only: last defined in 20261213180000_crm_accounts_people_leads
CREATE OR REPLACE FUNCTION crm_timeline_event_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."kind" IS DISTINCT FROM OLD."kind"
       OR NEW."accountId" IS DISTINCT FROM OLD."accountId"
       OR NEW."personId" IS DISTINCT FROM OLD."personId"
       OR NEW."leadId" IS DISTINCT FROM OLD."leadId"
       OR NEW."actorUserId" IS DISTINCT FROM OLD."actorUserId"
       OR NEW."dataJson" IS DISTINCT FROM OLD."dataJson"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_TIMELINE_APPEND_ONLY: a timeline entry is never changed';
    END IF;
    IF NEW."body" IS DISTINCT FROM OLD."body" AND NOT (
           OLD."body" ~ '^v[12]:' AND (NEW."body" ~ '^v2:' OR (OLD."body" ~ '^v1:' AND NEW."body" ~ '^v1:'))) THEN
        RAISE EXCEPTION 'CRM_TIMELINE_APPEND_ONLY: a timeline entry is never changed';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_stage_change_append_only: last defined in 20261213210000_crm_deal_pipeline
CREATE OR REPLACE FUNCTION crm_stage_change_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'moveNote') IS DISTINCT FROM (to_jsonb(OLD) - 'moveNote') THEN
        RAISE EXCEPTION 'CRM_STAGE_CHANGE_APPEND_ONLY: a stage change is never changed';
    END IF;
    IF NEW."moveNote" IS DISTINCT FROM OLD."moveNote" AND NOT (
           OLD."moveNote" ~ '^v[12]:' AND (NEW."moveNote" ~ '^v2:' OR (OLD."moveNote" ~ '^v1:' AND NEW."moveNote" ~ '^v1:'))) THEN
        RAISE EXCEPTION 'CRM_STAGE_CHANGE_APPEND_ONLY: a stage change is never changed';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_quote_decision_guard: last defined in 20261214020000_crm_quote_decisions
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
               AND NOT (OLD."decisionNote" ~ '^v[12]:' AND (NEW."decisionNote" ~ '^v2:' OR (OLD."decisionNote" ~ '^v1:' AND NEW."decisionNote" ~ '^v1:'))))
           OR (NEW."signatoryName" IS DISTINCT FROM OLD."signatoryName"
               AND NOT (OLD."signatoryName" ~ '^v[12]:' AND (NEW."signatoryName" ~ '^v2:' OR (OLD."signatoryName" ~ '^v1:' AND NEW."signatoryName" ~ '^v1:'))))
           OR (NEW."acceptanceReference" IS DISTINCT FROM OLD."acceptanceReference"
               AND NOT (OLD."acceptanceReference" ~ '^v[12]:' AND (NEW."acceptanceReference" ~ '^v2:' OR (OLD."acceptanceReference" ~ '^v1:' AND NEW."acceptanceReference" ~ '^v1:')))) THEN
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

-- crm_quote_presentation_guard: last defined in 20261214030000_crm_quote_documents
CREATE OR REPLACE FUNCTION crm_quote_presentation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev_quote text;
    rev_hash text;
    rev_status "CrmQuoteRevisionStatus";
    rev_created timestamp;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'presentedToName' - 'presentationNote')
           IS DISTINCT FROM (to_jsonb(OLD) - 'presentedToName' - 'presentationNote')
           OR (NEW."presentedToName" IS DISTINCT FROM OLD."presentedToName"
               AND NOT (OLD."presentedToName" ~ '^v[12]:' AND (NEW."presentedToName" ~ '^v2:' OR (OLD."presentedToName" ~ '^v1:' AND NEW."presentedToName" ~ '^v1:'))))
           OR (NEW."presentationNote" IS DISTINCT FROM OLD."presentationNote"
               AND NOT (OLD."presentationNote" ~ '^v[12]:' AND (NEW."presentationNote" ~ '^v2:' OR (OLD."presentationNote" ~ '^v1:' AND NEW."presentationNote" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_WRITTEN_ONCE: a presentation record is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "quoteId", "contentHash", "status", "createdAt" INTO rev_quote, rev_hash, rev_status, rev_created
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF rev_quote IS DISTINCT FROM NEW."quoteId" OR rev_hash IS DISTINCT FROM NEW."contentHash" THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_REVISION: a presentation names its revision''s own quote and content hash';
    END IF;
    IF rev_status IS DISTINCT FROM 'PRESENTED' THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_STATE: a presentation is recorded on a presented revision, not %', rev_status;
    END IF;
    IF NEW."presentedAt" < rev_created OR NEW."presentedAt" > (now() AT TIME ZONE 'UTC') + interval '5 minutes' THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_TIME: a revision is presented after it was written, and not later than now';
    END IF;
    IF NEW."documentId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDocument"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."documentId" AND "revisionId" = NEW."revisionId") THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_DOCUMENT: a presentation names its revision''s own document';
    END IF;
    IF NEW."linkId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDocumentLink"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId" AND "revisionId" = NEW."revisionId") THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_LINK: a presentation names its revision''s own link';
    END IF;
    IF NEW."decisionId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmQuoteDecision"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."decisionId" AND "revisionId" = NEW."revisionId"
           AND "action" = 'PRESENT') THEN
        RAISE EXCEPTION 'CRM_QUOTE_PRESENTATION_DECISION: a presentation names its revision''s own PRESENT decision';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_invoice_attempt_guard: last defined in 20261214070100_crm_invoice_issue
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
               AND NOT (OLD."attemptNote" ~ '^v[12]:' AND (NEW."attemptNote" ~ '^v2:' OR (OLD."attemptNote" ~ '^v1:' AND NEW."attemptNote" ~ '^v1:')))) THEN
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

-- crm_invoice_intent_event_guard: last defined in 20261214070100_crm_invoice_issue
CREATE OR REPLACE FUNCTION crm_invoice_intent_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    it record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'intentNote') IS DISTINCT FROM (to_jsonb(OLD) - 'intentNote')
           OR (NEW."intentNote" IS DISTINCT FROM OLD."intentNote"
               AND NOT (OLD."intentNote" ~ '^v[12]:' AND (NEW."intentNote" ~ '^v2:' OR (OLD."intentNote" ~ '^v1:' AND NEW."intentNote" ~ '^v1:')))) THEN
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

-- crm_invoice_link_guard: last defined in 20261214070100_crm_invoice_issue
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

-- crm_invoice_balance_observation_guard: last defined in 20261214080000_crm_invoice_status
CREATE OR REPLACE FUNCTION crm_invoice_balance_observation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'observationNote') IS DISTINCT FROM (to_jsonb(OLD) - 'observationNote')
           OR (NEW."observationNote" IS DISTINCT FROM OLD."observationNote"
               AND NOT (OLD."observationNote" ~ '^v[12]:' AND (NEW."observationNote" ~ '^v2:' OR (OLD."observationNote" ~ '^v1:' AND NEW."observationNote" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_INVOICE_BALANCE_WRITTEN_ONCE: a balance observation is never rewritten; record a correction';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                      AND "status"::text = 'LINKED' AND "currency" = NEW."currency"
                      AND (NEW."amountMinor" IS NULL OR "grossMinor" = NEW."amountMinor")) THEN
        RAISE EXCEPTION 'CRM_INVOICE_BALANCE_INTENT: a balance is recorded for a linked intent, in its currency and for its gross';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId"
                      AND "intentId" = NEW."intentId" AND "state"::text = 'EFFECTIVE'
                      AND (NEW."observationSource" <> 'CONNECTION_READ'
                           OR ("linkSource" = 'PROVIDER' AND "connectionId" = NEW."connectionId"))) THEN
        RAISE EXCEPTION 'CRM_INVOICE_BALANCE_LINK: a balance is about the intent''s effective invoice, read from its own connection';
    END IF;
    IF NEW."correctsObservationId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceBalanceObservation"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."correctsObservationId"
                          AND "intentId" = NEW."intentId" AND "linkId" = NEW."linkId"
                          AND "observationSource" = 'FINANCE_CHECK' AND "amountMinor" IS NOT NULL) THEN
        RAISE EXCEPTION 'CRM_INVOICE_BALANCE_CORRECTION: a correction corrects a finance check of the same invoice';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_invoice_status_fact_guard: last defined in 20261214080000_crm_invoice_status
CREATE OR REPLACE FUNCTION crm_invoice_status_fact_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'factNote') IS DISTINCT FROM (to_jsonb(OLD) - 'factNote')
           OR (NEW."factNote" IS DISTINCT FROM OLD."factNote"
               AND NOT (OLD."factNote" ~ '^v[12]:' AND (NEW."factNote" ~ '^v2:' OR (OLD."factNote" ~ '^v1:' AND NEW."factNote" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_INVOICE_FACT_WRITTEN_ONCE: an invoice fact is never rewritten; retract it';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId" AND "status"::text = 'LINKED') THEN
        RAISE EXCEPTION 'CRM_INVOICE_FACT_INTENT: an invoice fact is recorded for a linked intent';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."linkId"
                      AND "intentId" = NEW."intentId" AND "state"::text = 'EFFECTIVE') THEN
        RAISE EXCEPTION 'CRM_INVOICE_FACT_LINK: an invoice fact is about the intent''s effective invoice';
    END IF;
    IF NEW."retractsFactId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceStatusFact"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."retractsFactId"
                          AND "intentId" = NEW."intentId" AND "linkId" = NEW."linkId"
                          AND "factKind" <> 'RETRACTED') THEN
        RAISE EXCEPTION 'CRM_INVOICE_FACT_RETRACTION: a retraction retracts a fact of the same invoice';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_mail_message_guard: last defined in 20261217160000_crm_mail_threads
CREATE OR REPLACE FUNCTION crm_mail_message_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    thread_connection text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "connectionId" INTO thread_connection FROM "CrmMailThread"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."threadId";
        IF thread_connection IS DISTINCT FROM NEW."connectionId" THEN
            RAISE EXCEPTION 'CRM_MAIL_MESSAGE_CONNECTION: a message belongs to its conversation''s connection';
        END IF;
        IF NEW."bodyRemovedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_MESSAGE_FRESH: a message is written with its body or without one, never as removed';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'senderAddress' - 'recipientAddresses' - 'messageSubject' - 'messageBody')
           = (to_jsonb(OLD) - 'senderAddress' - 'recipientAddresses' - 'messageSubject' - 'messageBody')
       AND (NEW."senderAddress" IS NOT DISTINCT FROM OLD."senderAddress"
            OR (OLD."senderAddress" ~ '^v[12]:' AND (NEW."senderAddress" ~ '^v2:' OR (OLD."senderAddress" ~ '^v1:' AND NEW."senderAddress" ~ '^v1:'))))
       AND (NEW."recipientAddresses" IS NOT DISTINCT FROM OLD."recipientAddresses"
            OR (OLD."recipientAddresses" ~ '^v[12]:' AND (NEW."recipientAddresses" ~ '^v2:' OR (OLD."recipientAddresses" ~ '^v1:' AND NEW."recipientAddresses" ~ '^v1:'))))
       AND (NEW."messageSubject" IS NOT DISTINCT FROM OLD."messageSubject"
            OR (OLD."messageSubject" ~ '^v[12]:' AND (NEW."messageSubject" ~ '^v2:' OR (OLD."messageSubject" ~ '^v1:' AND NEW."messageSubject" ~ '^v1:'))))
       AND (NEW."messageBody" IS NOT DISTINCT FROM OLD."messageBody"
            OR (OLD."messageBody" ~ '^v[12]:' AND (NEW."messageBody" ~ '^v2:' OR (OLD."messageBody" ~ '^v1:' AND NEW."messageBody" ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    IF OLD."bodyRemovedAt" IS NULL AND NEW."bodyRemovedAt" IS NOT NULL AND NEW."messageBody" IS NULL
       AND (to_jsonb(NEW) - 'messageBody' - 'bodyRemovedAt') = (to_jsonb(OLD) - 'messageBody' - 'bodyRemovedAt') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CRM_MAIL_MESSAGE_WRITTEN_ONCE: a message is never changed, apart from removing its body';
END;
$$;

-- crm_mail_thread_guard: last defined in 20261217160000_crm_mail_threads
CREATE OR REPLACE FUNCTION crm_mail_thread_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'OPEN' OR NEW."assigneeUserId" IS NOT NULL
           OR NEW."sharedAt" IS NOT NULL OR NEW."linkedByUserId" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_THREAD_FRESH: a conversation starts at version 1, open, unassigned and never shared';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'threadSubject' - 'updatedAt') = (to_jsonb(OLD) - 'threadSubject' - 'updatedAt')
       AND (NEW."threadSubject" IS NOT DISTINCT FROM OLD."threadSubject"
            OR (OLD."threadSubject" ~ '^v[12]:' AND (NEW."threadSubject" ~ '^v2:' OR (OLD."threadSubject" ~ '^v1:' AND NEW."threadSubject" ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."connectionId" IS DISTINCT FROM OLD."connectionId"
       OR NEW."providerThreadId" IS DISTINCT FROM OLD."providerThreadId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_FROZEN: a conversation''s connection, provider id and creation are never changed';
    END IF;
    IF NEW."messageCount" < OLD."messageCount" OR NEW."firstMessageAt" > OLD."firstMessageAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_HISTORY: a conversation never loses a message';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_VERSION: a change to a conversation moves its version by one';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_mail_reply_guard: last defined in 20261217180000_crm_mail_replies
CREATE OR REPLACE FUNCTION crm_mail_reply_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    thread_connection text;
    answered record;
    core_old jsonb;
    core_new jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status"::text <> 'QUEUED' OR NEW."version" <> 1 OR NEW."replyBody" IS NULL OR NEW."bodyRemovedAt" IS NOT NULL
           OR NEW."outcomeCode" IS NOT NULL OR NEW."sendingAt" IS NOT NULL OR NEW."settledAt" IS NOT NULL
           OR NEW."providerMessageId" IS NOT NULL OR NEW."sentMessageId" IS NOT NULL
           OR NEW."deliveryState" IS NOT NULL OR NEW."deliveryCheckedAt" IS NOT NULL
           OR NEW."cancelledByUserId" IS NOT NULL OR NEW."resolvedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FRESH: a reply is written queued, at version 1, with its text and nothing settled';
        END IF;
        SELECT "connectionId" INTO thread_connection FROM "CrmMailThread"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."threadId";
        IF thread_connection IS DISTINCT FROM NEW."connectionId" THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_CONNECTION: a reply is sent from its conversation''s mailbox';
        END IF;
        SELECT "threadId", "direction" INTO answered FROM "CrmMailMessage"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."inReplyToMessageId";
        IF NOT FOUND OR answered."threadId" <> NEW."threadId" OR answered."direction"::text <> 'INBOUND' THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_ANSWERS: a reply answers an inbound message of its conversation';
        END IF;
        RETURN NEW;
    END IF;

    core_old := to_jsonb(OLD) - 'replyRecipient' - 'replySubject' - 'replyBody' - 'bodyRemovedAt' - 'updatedAt';
    core_new := to_jsonb(NEW) - 'replyRecipient' - 'replySubject' - 'replyBody' - 'bodyRemovedAt' - 'updatedAt';

    -- No step: a re-wrap, or removing the text, and nothing else.
    IF core_new = core_old THEN
        IF NOT (NEW."replyRecipient" IS NOT DISTINCT FROM OLD."replyRecipient"
                OR (OLD."replyRecipient" ~ '^v[12]:' AND (NEW."replyRecipient" ~ '^v2:' OR (OLD."replyRecipient" ~ '^v1:' AND NEW."replyRecipient" ~ '^v1:'))))
           OR NOT (NEW."replySubject" IS NOT DISTINCT FROM OLD."replySubject"
                   OR (OLD."replySubject" ~ '^v[12]:' AND (NEW."replySubject" ~ '^v2:' OR (OLD."replySubject" ~ '^v1:' AND NEW."replySubject" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s recipient and subject are never changed';
        END IF;
        IF OLD."bodyRemovedAt" IS NULL AND NEW."bodyRemovedAt" IS NOT NULL AND NEW."replyBody" IS NULL THEN
            RETURN NEW;
        END IF;
        IF NEW."bodyRemovedAt" IS DISTINCT FROM OLD."bodyRemovedAt"
           OR NOT (NEW."replyBody" IS NOT DISTINCT FROM OLD."replyBody"
                   OR (OLD."replyBody" ~ '^v[12]:' AND (NEW."replyBody" ~ '^v2:' OR (OLD."replyBody" ~ '^v1:' AND NEW."replyBody" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s text is never changed, only removed';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."replyRecipient" IS DISTINCT FROM OLD."replyRecipient" OR NEW."replySubject" IS DISTINCT FROM OLD."replySubject"
       OR NEW."replyBody" IS DISTINCT FROM OLD."replyBody" OR NEW."bodyRemovedAt" IS DISTINCT FROM OLD."bodyRemovedAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s text is never changed with a step';
    END IF;
    IF (core_new - 'status' - 'outcomeCode' - 'sendingAt' - 'settledAt' - 'providerMessageId' - 'sentMessageId'
            - 'deliveryState' - 'deliveryCheckedAt' - 'cancelledByUserId' - 'resolvedByUserId' - 'resolvedAt' - 'version')
       IS DISTINCT FROM
       (core_old - 'status' - 'outcomeCode' - 'sendingAt' - 'settledAt' - 'providerMessageId' - 'sentMessageId'
            - 'deliveryState' - 'deliveryCheckedAt' - 'cancelledByUserId' - 'resolvedByUserId' - 'resolvedAt' - 'version') THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s author, conversation and command are never changed';
    END IF;

    -- A sent reply's delivery: PENDING, then DELIVERED or FAILED once; no version.
    IF NEW."status" = OLD."status" THEN
        IF OLD."status"::text <> 'SENT' OR NEW."version" <> OLD."version"
           OR (core_new - 'deliveryState' - 'deliveryCheckedAt') IS DISTINCT FROM (core_old - 'deliveryState' - 'deliveryCheckedAt')
           OR NEW."deliveryCheckedAt" IS NULL
           OR (OLD."deliveryState"::text <> 'PENDING' AND NEW."deliveryState" IS DISTINCT FROM OLD."deliveryState") THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: only a sent reply''s pending delivery moves without a step';
        END IF;
        RETURN NEW;
    END IF;

    IF NOT ((OLD."status"::text = 'QUEUED' AND NEW."status"::text IN ('SENDING', 'FAILED', 'SUPPRESSED', 'CANCELLED'))
            OR (OLD."status"::text = 'SENDING' AND NEW."status"::text IN ('SENT', 'FAILED', 'UNKNOWN'))
            OR (OLD."status"::text = 'UNKNOWN' AND NEW."status"::text IN ('RESOLVED_SENT', 'RESOLVED_NOT_SENT'))) THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a reply does not take that step';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: every step moves the version by one';
    END IF;
    IF OLD."sendingAt" IS NOT NULL AND NEW."sendingAt" IS DISTINCT FROM OLD."sendingAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a reply''s sending time never moves';
    END IF;
    IF OLD."status"::text = 'UNKNOWN'
       AND (NEW."outcomeCode" IS DISTINCT FROM OLD."outcomeCode" OR NEW."settledAt" IS DISTINCT FROM OLD."settledAt") THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a resolution keeps why the reply was unknown';
    END IF;
    IF NEW."status"::text = 'SENT'
       AND NOT EXISTS (SELECT 1 FROM "CrmMailMessage"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."sentMessageId"
                          AND "connectionId" = NEW."connectionId" AND "direction" = 'OUTBOUND'
                          AND "providerMessageId" = NEW."providerMessageId") THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_SENT_COPY: a sent reply names the outbound copy of the provider''s message';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_channel_connection_guard: last defined in 20261218100000_crm_calendar_events
CREATE OR REPLACE FUNCTION crm_channel_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."contentEnabledAt" IS NOT NULL OR NEW."replyEnabledAt" IS NOT NULL
           OR NEW."writeEnabledAt" IS NOT NULL OR NEW."syncPausedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL
           OR NEW."lastSyncAt" IS NOT NULL OR NEW."syncCursor" IS NOT NULL OR NEW."syncFailureCount" <> 0
           OR NEW."syncFullReadSince" IS NOT NULL OR NEW."lastCheckedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FRESH: a connection starts at version 1 with the least access, never synced or checked';
        END IF;
        RETURN NEW;
    END IF;
    -- The key-rotation sweeps re-wrap the encrypted columns with a raw UPDATE:
    -- ciphertext in, `v2:` ciphertext out, every other column unchanged.
    IF (to_jsonb(NEW) - 'channelAddress' - 'grantToken' - 'updatedAt')
           = (to_jsonb(OLD) - 'channelAddress' - 'grantToken' - 'updatedAt')
       AND (NEW."channelAddress" IS NOT DISTINCT FROM OLD."channelAddress"
            OR (OLD."channelAddress" ~ '^v[12]:' AND (NEW."channelAddress" ~ '^v2:' OR (OLD."channelAddress" ~ '^v1:' AND NEW."channelAddress" ~ '^v1:'))))
       AND (NEW."grantToken" IS NOT DISTINCT FROM OLD."grantToken"
            OR (OLD."grantToken" ~ '^v[12]:' AND (NEW."grantToken" ~ '^v2:' OR (OLD."grantToken" ~ '^v1:' AND NEW."grantToken" ~ '^v1:')))) THEN
        RETURN NEW;
    END IF;
    IF OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_REVOKED: a revoked connection is never changed';
    END IF;
    IF NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."provider" IS DISTINCT FROM OLD."provider"
       OR NEW."channelAddressHash" IS DISTINCT FROM OLD."channelAddressHash"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FROZEN: a connection''s kind, provider, address and creation are never changed';
    END IF;
    -- A manager's change (anything but the sync and check results) moves the
    -- version by one; a sync or check result alone leaves it where it was, so
    -- a background synchronisation never makes a manager's page stale.
    IF (to_jsonb(NEW) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'syncFullReadSince'
            - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'syncFullReadSince'
            - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode') THEN
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a manager''s change to a connection moves its version by one';
        END IF;
    ELSIF NEW."version" <> OLD."version" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a sync or check result moves no version';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_campaign_revision_guard: last defined in 20261218170100_crm_campaigns
CREATE OR REPLACE FUNCTION crm_campaign_revision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    campaign_status text;
    last_number integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'revisionSubjectBg' - 'revisionSubjectEn' - 'revisionBodyBg' - 'revisionBodyEn')
           IS DISTINCT FROM (to_jsonb(OLD) - 'revisionSubjectBg' - 'revisionSubjectEn' - 'revisionBodyBg' - 'revisionBodyEn')
           OR (NEW."revisionSubjectBg" IS DISTINCT FROM OLD."revisionSubjectBg"
               AND NOT (OLD."revisionSubjectBg" ~ '^v[12]:' AND (NEW."revisionSubjectBg" ~ '^v2:' OR (OLD."revisionSubjectBg" ~ '^v1:' AND NEW."revisionSubjectBg" ~ '^v1:'))))
           OR (NEW."revisionSubjectEn" IS DISTINCT FROM OLD."revisionSubjectEn"
               AND NOT (OLD."revisionSubjectEn" ~ '^v[12]:' AND (NEW."revisionSubjectEn" ~ '^v2:' OR (OLD."revisionSubjectEn" ~ '^v1:' AND NEW."revisionSubjectEn" ~ '^v1:'))))
           OR (NEW."revisionBodyBg" IS DISTINCT FROM OLD."revisionBodyBg"
               AND NOT (OLD."revisionBodyBg" ~ '^v[12]:' AND (NEW."revisionBodyBg" ~ '^v2:' OR (OLD."revisionBodyBg" ~ '^v1:' AND NEW."revisionBodyBg" ~ '^v1:'))))
           OR (NEW."revisionBodyEn" IS DISTINCT FROM OLD."revisionBodyEn"
               AND NOT (OLD."revisionBodyEn" ~ '^v[12]:' AND (NEW."revisionBodyEn" ~ '^v2:' OR (OLD."revisionBodyEn" ~ '^v1:' AND NEW."revisionBodyEn" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_REVISION_WRITTEN_ONCE: a campaign revision is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "status"::text INTO campaign_status FROM "CrmCampaign"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
    IF campaign_status IS NULL OR campaign_status NOT IN ('DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED') THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_CONTENT_LOCKED: a campaign''s message is not changed once sending has started';
    END IF;
    SELECT max("revisionNumber") INTO last_number FROM "CrmCampaignRevision"
     WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."campaignId";
    IF NEW."revisionNumber" <> COALESCE(last_number, 0) + 1 THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_REVISION_ORDER: revisions are numbered 1, 2, 3… per campaign';
    END IF;
    IF NEW."formId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmIntakeForm" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."formId" AND "status" = 'PUBLISHED'
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_FORM_NOT_PUBLISHED: a campaign links only a published form';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_sales_order_event_guard: last defined in 20261219120100_crm_stock_fulfilment
CREATE OR REPLACE FUNCTION crm_sales_order_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ord record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'orderNote') IS DISTINCT FROM (to_jsonb(OLD) - 'orderNote')
           OR (NEW."orderNote" IS DISTINCT FROM OLD."orderNote"
               AND NOT (OLD."orderNote" ~ '^v[12]:' AND (NEW."orderNote" ~ '^v2:' OR (OLD."orderNote" ~ '^v1:' AND NEW."orderNote" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_WRITTEN_ONCE: a sales order''s history is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "status", "version", "confirmedAt", "confirmationChannel", "cancelReasonCode" INTO ord
      FROM "CrmSalesOrder" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."orderId";
    IF NOT FOUND OR ord."status" IS DISTINCT FROM NEW."toStatus" OR ord."version" IS DISTINCT FROM NEW."toVersion"
       OR (NEW."kind" = 'CONFIRMED' AND (ord."confirmedAt" IS DISTINCT FROM NEW."occurredAt"
                                         OR ord."confirmationChannel" IS DISTINCT FROM NEW."channel"))
       OR (NEW."kind" = 'CANCELLED' AND ord."cancelReasonCode" IS DISTINCT FROM NEW."reasonCode") THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_STEP: an event names the step its order just took';
    END IF;
    IF NEW."kind" = 'FULFILMENT' AND NOT EXISTS (
        SELECT 1 FROM "CrmStockMovement"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId" AND "orderId" = NEW."orderId" AND "state" = 'APPLIED') THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_MOVEMENT: a fulfilment step names an applied movement of its order';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_delivery_note_guard: last defined in 20261219140100_crm_delivery_notes
CREATE OR REPLACE FUNCTION crm_delivery_note_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    tpl record;
    ver_template text;
    ver_number int;
    file_sha text;
    file_size int;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'deliverToAddress' - 'deliveryFieldValues') IS DISTINCT FROM (to_jsonb(OLD) - 'deliverToAddress' - 'deliveryFieldValues')
           OR (NEW."deliverToAddress" IS DISTINCT FROM OLD."deliverToAddress"
               AND NOT (OLD."deliverToAddress" ~ '^v[12]:' AND (NEW."deliverToAddress" ~ '^v2:' OR (OLD."deliverToAddress" ~ '^v1:' AND NEW."deliverToAddress" ~ '^v1:'))))
           OR (NEW."deliveryFieldValues" IS DISTINCT FROM OLD."deliveryFieldValues"
               AND NOT (OLD."deliveryFieldValues" ~ '^v[12]:' AND (NEW."deliveryFieldValues" ~ '^v2:' OR (OLD."deliveryFieldValues" ~ '^v1:' AND NEW."deliveryFieldValues" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_DELIVERY_NOTE_WRITTEN_ONCE: a delivery note is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "kind", "state", "orderId", "occurredAt" INTO mv
      FROM "CrmStockMovement" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId";
    IF NOT FOUND OR mv."kind" IS DISTINCT FROM 'DELIVERY' OR mv."state" IS DISTINCT FROM 'APPLIED'
       OR mv."orderId" IS DISTINCT FROM NEW."orderId" OR mv."occurredAt" IS DISTINCT FROM NEW."deliveredAt" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_MOVEMENT: a delivery note names a delivery read onto its order, and that delivery''s date';
    END IF;
    SELECT "latestVersion", "retiredAt" INTO tpl
      FROM "CrmDeliveryNoteTemplate" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."templateId";
    SELECT "templateId", "versionNumber" INTO ver_template, ver_number
      FROM "CrmDeliveryNoteTemplateVersion" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."templateVersionId";
    IF tpl."retiredAt" IS NOT NULL OR ver_template IS DISTINCT FROM NEW."templateId"
       OR ver_number IS DISTINCT FROM tpl."latestVersion" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_TEMPLATE: a delivery note is issued from the latest version of a template still offered';
    END IF;
    SELECT "sha256", "sizeBytes" INTO file_sha, file_size
      FROM "FileRecord" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."fileRecordId";
    IF file_sha IS DISTINCT FROM NEW."sha256" OR file_size IS DISTINCT FROM NEW."sizeBytes" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_FILE: a delivery note names a file record holding its own bytes';
    END IF;
    RETURN NEW;
END;
$$;

-- crm_import_row_guard: last defined in 20261213200000_crm_csv_import
--
-- The seventeenth, and the one with no re-wrap exception at all: a COMMITTED
-- row refused every UPDATE, so its `stagedCells` (in the encryption manifest,
-- NOT NULL, kept after the commit) stopped both the master-key sweep and the
-- tenant-DEK sweep. A committed row now admits exactly the re-wrap: only
-- `stagedCells` moves, from ciphertext to ciphertext in the shapes above.
CREATE OR REPLACE FUNCTION crm_import_row_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."batchId" IS DISTINCT FROM OLD."batchId"
       OR NEW."lineNumber" IS DISTINCT FROM OLD."lineNumber" THEN
        RAISE EXCEPTION 'CRM_IMPORT_ROW_FIXED: a row keeps its import and its line';
    END IF;
    IF OLD."status" = 'COMMITTED' AND NOT (
           (to_jsonb(NEW) - 'stagedCells') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'stagedCells')
       AND OLD."stagedCells" ~ '^v[12]:'
       AND (NEW."stagedCells" ~ '^v2:' OR (OLD."stagedCells" ~ '^v1:' AND NEW."stagedCells" ~ '^v1:'))) THEN
        RAISE EXCEPTION 'CRM_IMPORT_ROW_COMMITTED: a committed row is history';
    END IF;
    RETURN NEW;
END;
$$;
