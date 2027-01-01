-- CRM: an ERP invoice an entry could not take (owner decision, 31 December 2026).
--
-- ERP tells CRM of the invoice it issued for a request. When the entry was being
-- issued through an accounting connection, was in review, or held other figures,
-- CRM wrote an audit row and nothing else, so the same sale could be invoiced
-- twice. Such an answer is a row now. While one is unsettled, no attempt starts,
-- a held entry is not released and no reference is typed; finance settles it, or
-- ERP voids the invoice.
--
-- Additive: one new table, three new triggers that ask only about it, two rules
-- widened, and ERP's void of its invoice recorded while the entry is in review,
-- after which an invoice that waits there is not confirmed. Every existing row
-- satisfies them, and an entry with no row in the new table behaves as before.
-- Nothing is back-filled: an answer that came before this is still only in the
-- audit trail (CRM_INVOICE_ERP_ISSUED_NOT_APPLIED), which holds no amount.

CREATE TABLE "CrmInvoiceErpNotice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "issuerDocumentId" TEXT NOT NULL,
    "issuerBookId" TEXT NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "issueDay" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "intentStatus" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settleCode" TEXT,
    "settledAt" TIMESTAMP(3),
    "settledByUserId" TEXT,
    "settleNote" TEXT,
    "settleCommandId" TEXT,
    "settleCommandFingerprint" TEXT,

    CONSTRAINT "CrmInvoiceErpNotice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmInvoiceErpNotice_tenantId_intentId_receivedAt_idx" ON "CrmInvoiceErpNotice"("tenantId", "intentId", "receivedAt");
CREATE INDEX "CrmInvoiceErpNotice_tenantId_settledAt_receivedAt_idx" ON "CrmInvoiceErpNotice"("tenantId", "settledAt", "receivedAt");
CREATE UNIQUE INDEX "CrmInvoiceErpNotice_tenantId_id_key" ON "CrmInvoiceErpNotice"("tenantId", "id");
CREATE UNIQUE INDEX "CrmInvoiceErpNotice_tenantId_issuerDocumentId_key" ON "CrmInvoiceErpNotice"("tenantId", "issuerDocumentId");
CREATE UNIQUE INDEX "CrmInvoiceErpNotice_tenantId_settleCommandId_key" ON "CrmInvoiceErpNotice"("tenantId", "settleCommandId");

ALTER TABLE "CrmInvoiceErpNotice" ADD CONSTRAINT "CrmInvoiceErpNotice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmInvoiceErpNotice" ADD CONSTRAINT "CrmInvoiceErpNotice_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Settled by a person with their command, or by ERP's void with neither a
-- person nor a note. OTHER needs the note.
ALTER TABLE "CrmInvoiceErpNotice" ADD CONSTRAINT "CrmInvoiceErpNotice_shape"
    CHECK (
        "issuerDocumentId" ~ '^[A-Za-z0-9_-]{1,64}$'
        AND "issuerBookId" ~ '^[A-Za-z0-9_-]{1,64}$'
        AND "documentNumber" ~ '^[^[:cntrl:]]{1,100}$'
        AND "issueDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "grossMinor" >= 0
        AND "contentDigest" ~ '^[0-9a-f]{64}$'
        AND "intentStatus" IN ('HELD', 'ISSUING', 'IN_REVIEW')
        AND ("settleCode" IS NULL OR "settleCode" IN ('ERP_INVOICE_STANDS', 'LINKED_INVOICE_STANDS', 'OTHER', 'ERP_VOIDED'))
        AND (("settleCode" IS NULL) = ("settledAt" IS NULL))
        AND (("settleCode" IS NULL) = ("settleCommandId" IS NULL))
        AND (("settleCode" IS NULL) = ("settleCommandFingerprint" IS NULL))
        AND ("settleCommandFingerprint" IS NULL OR "settleCommandFingerprint" ~ '^[0-9a-f]{64}$')
        AND (("settleCode" IS NOT NULL AND "settleCode" <> 'ERP_VOIDED') = ("settledByUserId" IS NOT NULL))
        AND (("settleCode" IS NOT DISTINCT FROM 'ERP_VOIDED') = ("settleCommandId" IS NOT DISTINCT FROM 'erp-voided/' || "issuerDocumentId"))
        AND ("settleNote" IS NULL OR "settledByUserId" IS NOT NULL)
        AND ("settleCode" IS DISTINCT FROM 'OTHER' OR "settleNote" IS NOT NULL)
    );

-- Written unsettled, on an entry that could not take the invoice; settled once;
-- afterwards only a key-rotation sweep may re-wrap the note.
CREATE OR REPLACE FUNCTION crm_invoice_erp_notice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."settledAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_FRESH: an ERP invoice an entry could not take is recorded unsettled';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."intentId"
                          AND "status"::text = NEW."intentStatus") THEN
            RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_INTENT: it names an entry that is held, being issued or in review, as it stands';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'settleCode' - 'settledAt' - 'settledByUserId' - 'settleNote' - 'settleCommandId' - 'settleCommandFingerprint')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'settleCode' - 'settledAt' - 'settledByUserId' - 'settleNote' - 'settleCommandId' - 'settleCommandFingerprint') THEN
        RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_FROZEN: what ERP answered is never changed';
    END IF;
    IF OLD."settledAt" IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'settleNote') IS DISTINCT FROM (to_jsonb(OLD) - 'settleNote')
           OR (NEW."settleNote" IS DISTINCT FROM OLD."settleNote"
               AND NOT (OLD."settleNote" ~ '^v[12]:' AND (NEW."settleNote" ~ '^v2:' OR (OLD."settleNote" ~ '^v1:' AND NEW."settleNote" ~ '^v1:')))) THEN
            RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_SETTLED: it is settled once';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."settleCode" = 'ERP_INVOICE_STANDS'
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceLink"
                        WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."intentId"
                          AND "commandId" = 'erp-issued/' || NEW."issuerDocumentId") THEN
        RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_LINK: ERP''s invoice stands only once the entry names it';
    END IF;
    IF NEW."settleCode" = 'LINKED_INVOICE_STANDS'
       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceIntent" i
                         JOIN "CrmInvoiceLink" l ON l."tenantId" = i."tenantId" AND l."intentId" = i."id" AND l."state"::text = 'EFFECTIVE'
                        WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."intentId" AND i."status"::text = 'LINKED') THEN
        RAISE EXCEPTION 'CRM_INVOICE_ERP_NOTICE_LINK: another invoice stands only on an entry that has one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_erp_notice_guard ON "CrmInvoiceErpNotice";
CREATE TRIGGER crm_invoice_erp_notice_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceErpNotice"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_erp_notice_guard();

-- The block, for every writer: no attempt is sent, no held entry goes back to
-- the queue and no reference is typed while one is unsettled. Recording a lost
-- attempt again sends nothing, so it passes, as reconciling an open one does.
-- Keep the function VOLATILE: it must see what committed while its row waited.
CREATE OR REPLACE FUNCTION crm_invoice_erp_notice_blocks() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    entry text := to_jsonb(NEW) ->> (CASE WHEN TG_TABLE_NAME = 'CrmInvoiceIntent' THEN 'id' ELSE 'intentId' END);
BEGIN
    IF EXISTS (SELECT 1 FROM "CrmInvoiceErpNotice"
                WHERE "tenantId" = NEW."tenantId" AND "intentId" = entry AND "settledAt" IS NULL) THEN
        RAISE EXCEPTION 'CRM_INVOICE_ERP_ALSO_ISSUED: ERP issued an invoice for this entry too; settle it first';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_attempt_erp_notice ON "CrmInvoiceAttempt";
CREATE TRIGGER crm_invoice_attempt_erp_notice
    BEFORE INSERT ON "CrmInvoiceAttempt"
    FOR EACH ROW WHEN (NEW."recoveredFromBookAt" IS NULL)
    EXECUTE FUNCTION crm_invoice_erp_notice_blocks();
DROP TRIGGER IF EXISTS crm_invoice_intent_erp_notice ON "CrmInvoiceIntent";
CREATE TRIGGER crm_invoice_intent_erp_notice
    BEFORE UPDATE ON "CrmInvoiceIntent"
    FOR EACH ROW WHEN (OLD."status" = 'HELD' AND NEW."status" = 'QUEUED')
    EXECUTE FUNCTION crm_invoice_erp_notice_blocks();
DROP TRIGGER IF EXISTS crm_invoice_link_erp_notice ON "CrmInvoiceLink";
CREATE TRIGGER crm_invoice_link_erp_notice
    BEFORE INSERT ON "CrmInvoiceLink"
    FOR EACH ROW WHEN (NEW."linkSource" = 'MANUAL')
    EXECUTE FUNCTION crm_invoice_erp_notice_blocks();

-- Its 20261225120000 body with one line changed: an entry being issued is also
-- linked with no attempt, by ERP's invoice when finance says that one stands.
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
                AND (("fromStatus" = 'ISSUING' AND "commandId" NOT LIKE 'erp-issued/%') = ("attemptId" IS NOT NULL)))
            OR ("kind" = 'REVIEW_OPENED' AND "fromStatus" IN ('HANDED_OFF', 'LINKED') AND "toStatus" = 'IN_REVIEW'
                AND "toVersion" > 1 AND "reasonCode" IN ('REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT', 'ISSUED_BY_ERP')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
            OR ("kind" = 'REVIEW_RESOLVED' AND "fromStatus" = 'IN_REVIEW' AND "toStatus" IN ('LINKED', 'HANDED_OFF')
                AND "toVersion" > 1
                AND "reasonCode" IN ('PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ERP_INVOICE_STANDS', 'ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER')
                AND "batchId" IS NULL AND "linkId" IS NOT NULL AND "attemptId" IS NULL)
        )
    );

-- Its 20261225120000 body with two cases added. An invoice ERP voided in review
-- is never confirmed. And ERP's invoice becomes the reference of an entry being
-- issued when finance settles it so, and every attempt of the entry ended
-- without an invoice.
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
                                   OR (NEW."state"::text = 'EFFECTIVE' AND "status"::text = 'ISSUING'
                                       AND EXISTS (SELECT 1 FROM "CrmInvoiceErpNotice"
                                                    WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."intentId"
                                                      AND "settledAt" IS NULL AND NEW."commandId" = 'erp-issued/' || "issuerDocumentId")
                                       AND NOT EXISTS (SELECT 1 FROM "CrmInvoiceAttempt"
                                                        WHERE "tenantId" = NEW."tenantId" AND "intentId" = NEW."intentId"
                                                          AND "state"::text NOT IN ('REFUSED', 'NOT_SENT', 'RESOLVED_NOT_ISSUED')))
                                   OR (NEW."state"::text = 'IN_REVIEW' AND "status"::text IN ('HANDED_OFF', 'LINKED')))) THEN
                RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT: ERP''s invoice is linked to an intent nobody took yet or one whose attempts made no invoice, and waits in review on one already taken';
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
        IF OLD."state"::text = 'IN_REVIEW' AND NEW."state"::text = 'EFFECTIVE'
           AND EXISTS (SELECT 1 FROM "CrmInvoiceStatusFact"
                        WHERE "tenantId" = NEW."tenantId" AND "linkId" = NEW."id" AND "factKind" = 'VOIDED') THEN
            RAISE EXCEPTION 'CRM_INVOICE_LINK_VOIDED: an invoice ERP voided while it waited in review is only dismissed';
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

-- Its 20261222180000 body with one case added: ERP's void of its own invoice
-- while the entry is in review, whether that one waits or another does.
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
    IF NEW."factKind" = 'VOIDED' AND NEW."commandId" LIKE 'erp-voided/%'
       AND EXISTS (SELECT 1 FROM "CrmInvoiceLink" l
                     JOIN "CrmInvoiceIntent" i ON i."tenantId" = l."tenantId" AND i."id" = l."intentId" AND i."status"::text = 'IN_REVIEW'
                    WHERE l."tenantId" = NEW."tenantId" AND l."id" = NEW."linkId" AND l."intentId" = NEW."intentId"
                      AND l."state"::text IN ('EFFECTIVE', 'IN_REVIEW') AND l."linkSource" = 'ERP') THEN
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

-- Never deleted by the application; UPDATE is granted for the one settling
-- stamp the trigger admits. A tenant purge removes the rows as the owning role.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceErpNotice" TO app_user;
        REVOKE DELETE ON "CrmInvoiceErpNotice" FROM app_user;
    END IF;
END
$$;

-- Tenant isolation and CRM's RESTRICTIVE module policy, as on its siblings.
ALTER TABLE "CrmInvoiceErpNotice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CrmInvoiceErpNotice" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CrmInvoiceErpNotice";
CREATE POLICY tenant_isolation ON "CrmInvoiceErpNotice"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "CrmInvoiceErpNotice";
CREATE POLICY tenant_isolation_insert ON "CrmInvoiceErpNotice"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "CrmInvoiceErpNotice";
CREATE POLICY superuser_bypass ON "CrmInvoiceErpNotice"
    USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "CrmInvoiceErpNotice";
CREATE POLICY module_visibility ON "CrmInvoiceErpNotice" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
