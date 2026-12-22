-- Inflect Business, P13 follow-up: recording a lost book invoice's attempt again.
--
-- After a database restore the accounting book may hold an invoice CRM issued
-- in the lost timeline: it carries an attempt's tag (`inflect:<...>`) and no
-- attempt in the restored database holds that tag, so CRM stays held
-- (`BOOK_TAG_UNRECORDED`). Finance records that attempt again from what the
-- book holds. Nothing is sent, so the connection's writes may be off and it
-- may be stopped.
--
-- `recoveredFromBookAt` marks such an attempt: when CRM read the invoice in
-- the book. It is written only while CRM is held after a restore, is frozen
-- with the rest of the request, never settles as anything but ACCEPTED with
-- the outcome RECOVERED_FROM_BOOK, and must have settled so by the time its
-- transaction commits. So the marker cannot be used to open an attempt that
-- would then be sent through a connection whose writes are off. Every other
-- rule on an attempt, its intent and its link is unchanged and applies: the
-- intent queued or issuing on that connection, the number after the last, one
-- open and one issued attempt per intent, the tag once per workspace, and
-- the effective link the attempt makes.
--
-- Additive for every existing row: one nullable column, a CHECK that accepts
-- every row the last one did, and a guard that treats an unmarked attempt
-- exactly as before.

ALTER TABLE "CrmInvoiceAttempt" ADD COLUMN     "recoveredFromBookAt" TIMESTAMP(3);

-- As in P07.3, plus the recovered attempt: an ACCEPTED attempt names an
-- outcome exactly when it was recovered from the book, and only that one.
ALTER TABLE "CrmInvoiceAttempt" DROP CONSTRAINT "CrmInvoiceAttempt_shape";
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
        AND ("state" <> 'ACCEPTED' OR (("outcomeCode" IS NULL) = ("recoveredFromBookAt" IS NULL)))
        AND ("recoveredFromBookAt" IS NULL
             OR ("state" IN ('DISPATCHING', 'ACCEPTED') AND "answerStatus" IS NULL
                 AND ("outcomeCode" IS NULL OR "outcomeCode" = 'RECOVERED_FROM_BOOK')))
        AND ("recoveredFromBookAt" IS NOT NULL OR "outcomeCode" IS DISTINCT FROM 'RECOVERED_FROM_BOOK')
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

-- As in P07.3, plus: a recovered attempt needs CRM held after a restore in
-- place of a connection in use with writes on.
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
        IF NEW."recoveredFromBookAt" IS NOT NULL THEN
            IF NOT EXISTS (SELECT 1 FROM "ModuleDispatchHold"
                            WHERE "tenantId" = NEW."tenantId" AND "module"::text = 'CRM' AND "releasedAt" IS NULL) THEN
                RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_RECOVERY: a lost attempt is recorded again only while CRM is held after a restore';
            END IF;
        ELSIF NOT EXISTS (SELECT 1 FROM "CrmAccountingConnection"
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

-- A recovered attempt is settled in the transaction that writes it.
CREATE OR REPLACE FUNCTION crm_invoice_attempt_recovery_settled() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."id" AND "state"::text <> 'ACCEPTED') THEN
        RAISE EXCEPTION 'CRM_INVOICE_ATTEMPT_RECOVERY: a recovered attempt is recorded with the invoice the book holds';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_attempt_recovery_settled ON "CrmInvoiceAttempt";
CREATE CONSTRAINT TRIGGER crm_invoice_attempt_recovery_settled
    AFTER INSERT ON "CrmInvoiceAttempt"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW."recoveredFromBookAt" IS NOT NULL)
    EXECUTE FUNCTION crm_invoice_attempt_recovery_settled();
