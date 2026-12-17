-- Inflect Business P07.3b: an issued invoice's balance and standing, kept as
-- separate facts.
--
-- A BALANCE OBSERVATION records what is unpaid on the invoice that is a
-- LINKED intent's effective reference, as one source stated it at one time:
-- a read of the connected book's closing operations (CONNECTION_READ, on a
-- PROVIDER link, naming its connection), or a check finance recorded from its
-- own books (FINANCE_CHECK, on any link). The amount is the intent's gross in
-- its currency (an invoice for the whole accepted quote), what is unpaid lies
-- between nothing and that amount, and the source's own time is kept. A book
-- that answers another amount, or cannot be read, writes nothing: CRM keeps
-- its last observation and shows how old it is. A finance check is corrected
-- by a new FINANCE_CHECK naming it (once: unique), with a closed reason; the
-- corrected row stays. ENTERED_IN_ERROR withdraws it and states no figures.
--
-- A STATUS FACT records that the invoice was DELIVERED (how), VOIDED (why,
-- with the credit note's number if any), or that a dispute was OPENED (about
-- what) or CLOSED (how), each with when it happened; a fact recorded in error
-- is RETRACTED by a new fact naming it (once: unique). Which facts may follow
-- which (one standing void, one open dispute at a time) is the usecase's,
-- under the intent's row lock.
--
-- Both are written once (triggers; no DELETE for `app_user`). The one admitted
-- update is a key-rotation sweep re-wrapping the encrypted note. Nothing here
-- writes to a book, sends a message or touches a payment.
--
-- Additive: two new tables, nothing existing changes (no workspace in
-- production holds CRM).

CREATE TABLE "CrmInvoiceBalanceObservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "observationSource" TEXT NOT NULL,
    "connectionId" TEXT,
    "currency" TEXT NOT NULL,
    "amountMinor" INTEGER,
    "unpaidMinor" INTEGER,
    "operationCount" INTEGER,
    "sourceTimestamp" TIMESTAMP(3),
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByUserId" TEXT NOT NULL,
    "correctsObservationId" TEXT,
    "correctionCode" TEXT,
    "observationNote" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmInvoiceBalanceObservation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmInvoiceStatusFact" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "factKind" TEXT NOT NULL,
    "factCode" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3),
    "externalReference" TEXT,
    "retractsFactId" TEXT,
    "factNote" TEXT,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmInvoiceStatusFact_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmInvoiceBalanceObservation_tenantId_intentId_observedAt_idx" ON "CrmInvoiceBalanceObservation"("tenantId", "intentId", "observedAt");

CREATE INDEX "CrmInvoiceBalanceObservation_tenantId_linkId_idx" ON "CrmInvoiceBalanceObservation"("tenantId", "linkId");

CREATE UNIQUE INDEX "CrmInvoiceBalanceObservation_tenantId_id_key" ON "CrmInvoiceBalanceObservation"("tenantId", "id");

CREATE UNIQUE INDEX "CrmInvoiceBalanceObservation_tenantId_commandId_key" ON "CrmInvoiceBalanceObservation"("tenantId", "commandId");

CREATE UNIQUE INDEX "CrmInvoiceBalanceObservation_tenantId_correctsObservationId_key" ON "CrmInvoiceBalanceObservation"("tenantId", "correctsObservationId");

CREATE INDEX "CrmInvoiceStatusFact_tenantId_intentId_recordedAt_idx" ON "CrmInvoiceStatusFact"("tenantId", "intentId", "recordedAt");

CREATE INDEX "CrmInvoiceStatusFact_tenantId_linkId_idx" ON "CrmInvoiceStatusFact"("tenantId", "linkId");

CREATE UNIQUE INDEX "CrmInvoiceStatusFact_tenantId_id_key" ON "CrmInvoiceStatusFact"("tenantId", "id");

CREATE UNIQUE INDEX "CrmInvoiceStatusFact_tenantId_commandId_key" ON "CrmInvoiceStatusFact"("tenantId", "commandId");

CREATE UNIQUE INDEX "CrmInvoiceStatusFact_tenantId_retractsFactId_key" ON "CrmInvoiceStatusFact"("tenantId", "retractsFactId");

ALTER TABLE "CrmInvoiceBalanceObservation" ADD CONSTRAINT "CrmInvoiceBalanceObservation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceBalanceObservation" ADD CONSTRAINT "CrmInvoiceBalanceObservation_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceBalanceObservation" ADD CONSTRAINT "CrmInvoiceBalanceObservation_tenantId_linkId_fkey" FOREIGN KEY ("tenantId", "linkId") REFERENCES "CrmInvoiceLink"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceStatusFact" ADD CONSTRAINT "CrmInvoiceStatusFact_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceStatusFact" ADD CONSTRAINT "CrmInvoiceStatusFact_tenantId_intentId_fkey" FOREIGN KEY ("tenantId", "intentId") REFERENCES "CrmInvoiceIntent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmInvoiceStatusFact" ADD CONSTRAINT "CrmInvoiceStatusFact_tenantId_linkId_fkey" FOREIGN KEY ("tenantId", "linkId") REFERENCES "CrmInvoiceLink"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shapes ─────────────────────────────────────────────────────────────────
-- A connection read names its connection and may count the book's closing
-- operations; a finance check names neither. A correction is a finance check
-- naming the one it corrects, with a closed reason; a withdrawal
-- (ENTERED_IN_ERROR) states no figures, every other observation states an
-- amount, what is unpaid (nothing up to the amount) and its source's time.
-- OTHER needs the note.
ALTER TABLE "CrmInvoiceBalanceObservation" ADD CONSTRAINT "CrmInvoiceBalanceObservation_shape"
    CHECK (
        "observationSource" IN ('CONNECTION_READ', 'FINANCE_CHECK')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND (("observationSource" = 'CONNECTION_READ') = ("connectionId" IS NOT NULL))
        AND ("operationCount" IS NULL OR ("observationSource" = 'CONNECTION_READ' AND "operationCount" BETWEEN 0 AND 100000))
        AND (("correctsObservationId" IS NULL) = ("correctionCode" IS NULL))
        AND ("correctionCode" IS NULL
             OR ("observationSource" = 'FINANCE_CHECK'
                 AND "correctionCode" IN ('ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_DATE', 'OTHER')))
        AND ("correctionCode" IS DISTINCT FROM 'OTHER' OR "observationNote" IS NOT NULL)
        AND (("correctionCode" IS NOT DISTINCT FROM 'ENTERED_IN_ERROR') = ("amountMinor" IS NULL))
        AND (("amountMinor" IS NULL) = ("unpaidMinor" IS NULL))
        AND (("amountMinor" IS NULL) = ("sourceTimestamp" IS NULL))
        AND ("amountMinor" IS NULL
             OR ("amountMinor" BETWEEN 0 AND 2000000000 AND "unpaidMinor" BETWEEN 0 AND "amountMinor"))
    );

-- Each kind takes its own closed code; a retraction names the fact it
-- retracts and happened at no time of its own; only a void carries a credit
-- note's number. OTHER needs the note.
ALTER TABLE "CrmInvoiceStatusFact" ADD CONSTRAINT "CrmInvoiceStatusFact_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND (("factKind" = 'RETRACTED') = ("retractsFactId" IS NOT NULL))
        AND (("factKind" = 'RETRACTED') = ("occurredAt" IS NULL))
        AND ("externalReference" IS NULL OR ("factKind" = 'VOIDED' AND "externalReference" ~ '^[^[:cntrl:]]{1,100}$'))
        AND (
            ("factKind" = 'DELIVERED' AND "factCode" IN ('EMAIL', 'POST', 'HAND', 'PORTAL', 'OTHER'))
            OR ("factKind" = 'VOIDED' AND "factCode" IN ('CREDIT_NOTE', 'CANCELLED_IN_BOOK', 'OTHER'))
            OR ("factKind" = 'DISPUTE_OPENED' AND "factCode" IN ('PRICE', 'QUANTITY', 'QUALITY', 'NOT_RECEIVED', 'OTHER'))
            OR ("factKind" = 'DISPUTE_CLOSED' AND "factCode" IN ('SETTLED', 'CREDIT_NOTE', 'WITHDRAWN', 'OTHER'))
            OR ("factKind" = 'RETRACTED' AND "factCode" IN ('ENTERED_IN_ERROR', 'OTHER'))
        )
        AND ("factCode" <> 'OTHER' OR "factNote" IS NOT NULL)
    );

-- A connection read's connection is held by the trigger below (the link's own
-- connection, which the link's trigger holds to the intent's issuer), not by a
-- foreign key: the column is empty on a finance check, as on CrmInvoiceLink.

-- ─── An observation is about the effective invoice, and is written once ────
-- Written for a LINKED intent, on its EFFECTIVE reference, in its currency and
-- for its gross. A connection read is of a book's invoice (a PROVIDER link) on
-- that link's own connection. A correction corrects a finance check of the
-- same invoice that is not itself a withdrawal. Afterwards only a key-rotation
-- sweep may re-wrap the note.
CREATE OR REPLACE FUNCTION crm_invoice_balance_observation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'observationNote') IS DISTINCT FROM (to_jsonb(OLD) - 'observationNote')
           OR (NEW."observationNote" IS DISTINCT FROM OLD."observationNote"
               AND NOT (OLD."observationNote" ~ '^v[12]:' AND NEW."observationNote" ~ '^v2:')) THEN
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
DROP TRIGGER IF EXISTS crm_invoice_balance_observation_guard ON "CrmInvoiceBalanceObservation";
CREATE TRIGGER crm_invoice_balance_observation_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceBalanceObservation"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_balance_observation_guard();

-- ─── A fact is about the effective invoice, and is written once ────────────
-- Written for a LINKED intent on its EFFECTIVE reference; a retraction
-- retracts a fact of the same invoice that is not itself a retraction.
-- Afterwards only a key-rotation sweep may re-wrap the note.
CREATE OR REPLACE FUNCTION crm_invoice_status_fact_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'factNote') IS DISTINCT FROM (to_jsonb(OLD) - 'factNote')
           OR (NEW."factNote" IS DISTINCT FROM OLD."factNote"
               AND NOT (OLD."factNote" ~ '^v[12]:' AND NEW."factNote" ~ '^v2:')) THEN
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
DROP TRIGGER IF EXISTS crm_invoice_status_fact_guard ON "CrmInvoiceStatusFact";
CREATE TRIGGER crm_invoice_status_fact_guard
    BEFORE INSERT OR UPDATE ON "CrmInvoiceStatusFact"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_status_fact_guard();

-- Never deleted by the application; UPDATE stays granted only for the
-- key-rotation re-wrap the triggers admit. A tenant purge, run by the owning
-- role in the order of the live foreign keys, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceBalanceObservation" TO app_user;
        REVOKE DELETE ON "CrmInvoiceBalanceObservation" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmInvoiceStatusFact" TO app_user;
        REVOKE DELETE ON "CrmInvoiceStatusFact" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P07.3a's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmInvoiceBalanceObservation', 'CrmInvoiceStatusFact'] LOOP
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
