-- Inflect Business P10.1: sales orders and the workspace's order policy.
--
-- An accepted quote revision becomes a SALES ORDER when the workspace works
-- through orders. The order and its lines copy the revision's terms; the
-- triggers check every copied value against the revision and its lines and
-- let only the status, the confirmation's and the cancellation's facts and
-- the version move afterwards, each step with an event written once.
--
-- The ORDER POLICY decides how an accepted revision reaches finance: DIRECT
-- or ORDER_REQUIRED. Both paths end in the one invoice intent per workspace
-- and revision; a trigger on the intent refuses an offer that would bypass a
-- required or pending confirmation, so no path skips the order silently.
--
-- Additive: three enums and four tables, read and written by CRM alone (no
-- workspace in production holds CRM). Nothing writes stock or sends anything.

-- CreateEnum
CREATE TYPE "CrmOrderPolicy" AS ENUM ('DIRECT', 'ORDER_REQUIRED');

-- CreateEnum
CREATE TYPE "CrmSalesOrderStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CrmSalesOrderEventKind" AS ENUM ('CREATED', 'CONFIRMED', 'CANCELLED');

-- CreateTable
CREATE TABLE "CrmOrderSettings" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderPolicy" "CrmOrderPolicy" NOT NULL DEFAULT 'DIRECT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmOrderSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmSalesOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderNumber" INTEGER NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "quoteNumber" INTEGER NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "status" "CrmSalesOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerReference" TEXT,
    "shopReference" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "confirmationChannel" TEXT,
    "cancelReasonCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createKey" TEXT,
    "createFingerprint" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmSalesOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmSalesOrderLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" TEXT,
    "lineLabel" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "quantity" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmSalesOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmSalesOrderEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "CrmSalesOrderEventKind" NOT NULL,
    "fromStatus" "CrmSalesOrderStatus",
    "toStatus" "CrmSalesOrderStatus" NOT NULL,
    "toVersion" INTEGER NOT NULL,
    "channel" TEXT,
    "occurredAt" TIMESTAMP(3),
    "reasonCode" TEXT,
    "orderNote" TEXT,
    "actorUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmSalesOrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmOrderSettings_tenantId_key" ON "CrmOrderSettings"("tenantId");

-- CreateIndex
CREATE INDEX "CrmSalesOrder_tenantId_revisionId_idx" ON "CrmSalesOrder"("tenantId", "revisionId");

-- CreateIndex
CREATE INDEX "CrmSalesOrder_tenantId_status_createdAt_idx" ON "CrmSalesOrder"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CrmSalesOrder_tenantId_createdAt_idx" ON "CrmSalesOrder"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmSalesOrder_tenantId_dealId_idx" ON "CrmSalesOrder"("tenantId", "dealId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrder_tenantId_id_key" ON "CrmSalesOrder"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrder_tenantId_orderNumber_key" ON "CrmSalesOrder"("tenantId", "orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrder_tenantId_createKey_key" ON "CrmSalesOrder"("tenantId", "createKey");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrderLine_tenantId_id_key" ON "CrmSalesOrderLine"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrderLine_tenantId_orderId_position_key" ON "CrmSalesOrderLine"("tenantId", "orderId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrderEvent_tenantId_id_key" ON "CrmSalesOrderEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrderEvent_tenantId_commandId_key" ON "CrmSalesOrderEvent"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSalesOrderEvent_tenantId_orderId_toVersion_key" ON "CrmSalesOrderEvent"("tenantId", "orderId", "toVersion");

-- AddForeignKey
ALTER TABLE "CrmOrderSettings" ADD CONSTRAINT "CrmOrderSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrder" ADD CONSTRAINT "CrmSalesOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrder" ADD CONSTRAINT "CrmSalesOrder_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmQuoteRevision"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrderLine" ADD CONSTRAINT "CrmSalesOrderLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrderLine" ADD CONSTRAINT "CrmSalesOrderLine_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "CrmSalesOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrderEvent" ADD CONSTRAINT "CrmSalesOrderEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSalesOrderEvent" ADD CONSTRAINT "CrmSalesOrderEvent_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "CrmSalesOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── One order that is not cancelled per revision ──────────────────────────
-- A cancelled order stays as history; a new order may then be opened.
CREATE UNIQUE INDEX "CrmSalesOrder_live_revision_key"
    ON "CrmSalesOrder"("tenantId", "revisionId") WHERE "status" <> 'CANCELLED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "CrmOrderSettings" ADD CONSTRAINT "CrmOrderSettings_shape"
    CHECK ("version" >= 1);

-- The order's figures are a revision's; its confirmation is set exactly when
-- it has been confirmed (and kept when a confirmed order is cancelled), its
-- cancellation reason exactly when it is cancelled, each from a closed list.
ALTER TABLE "CrmSalesOrder" ADD CONSTRAINT "CrmSalesOrder_shape"
    CHECK (
        "orderNumber" >= 1
        AND "quoteNumber" >= 1
        AND "revisionNumber" >= 1
        AND "currency" ~ '^[A-Z]{3}$'
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "taxMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "taxMinor"
        AND "lineCount" BETWEEN 1 AND 100
        AND "version" >= 1
        AND ("customerReference" IS NULL OR char_length("customerReference") BETWEEN 1 AND 100)
        AND ("shopReference" IS NULL OR char_length("shopReference") BETWEEN 1 AND 100)
        AND (("confirmedAt" IS NULL) = ("confirmationChannel" IS NULL))
        AND ("confirmationChannel" IS NULL
             OR "confirmationChannel" IN ('EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER'))
        AND (("status" = 'CANCELLED') = ("cancelReasonCode" IS NOT NULL))
        AND ("cancelReasonCode" IS NULL
             OR "cancelReasonCode" IN ('CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'))
        AND ("status" <> 'DRAFT' OR "confirmedAt" IS NULL)
        AND ("status" NOT IN ('CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED') OR "confirmedAt" IS NOT NULL)
        AND (("createKey" IS NULL) = ("createFingerprint" IS NULL))
        AND ("createFingerprint" IS NULL OR "createFingerprint" ~ '^[0-9a-f]{64}$')
    );

ALTER TABLE "CrmSalesOrderLine" ADD CONSTRAINT "CrmSalesOrderLine_shape"
    CHECK (
        "position" BETWEEN 1 AND 100
        AND "quantity" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND char_length("lineLabel") >= 1
        AND char_length("unitLabel") >= 1
        AND "netMinor" BETWEEN 0 AND 2000000000
        AND "taxMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" BETWEEN 0 AND 2000000000
        AND "grossMinor" = "netMinor" + "taxMinor"
    );

-- Each kind of step moves the status one way: opening writes a draft
-- (version 1), a confirmation confirms a draft with its channel and time, a
-- cancellation ends a draft or a confirmed order with a reason.
ALTER TABLE "CrmSalesOrderEvent" ADD CONSTRAINT "CrmSalesOrderEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (
            ("kind" = 'CREATED' AND "fromStatus" IS NULL AND "toStatus" = 'DRAFT' AND "toVersion" = 1
                AND "channel" IS NULL AND "occurredAt" IS NULL AND "reasonCode" IS NULL)
            OR ("kind" = 'CONFIRMED' AND "fromStatus" = 'DRAFT' AND "toStatus" = 'CONFIRMED' AND "toVersion" > 1
                AND "channel" IN ('EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER')
                AND "occurredAt" IS NOT NULL AND "reasonCode" IS NULL)
            OR ("kind" = 'CANCELLED' AND "fromStatus" IN ('DRAFT', 'CONFIRMED') AND "toStatus" = 'CANCELLED' AND "toVersion" > 1
                AND "channel" IS NULL AND "occurredAt" IS NULL
                AND "reasonCode" IN ('CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'))
        )
    );

-- ─── An order is its accepted revision's, and its terms are frozen ─────────
-- On insert it names an ACCEPTED revision and copies that revision's quote,
-- number, currency, amounts, content hash and line count, the quote's number
-- and deal and the deal's account; it starts a draft at version 1.
-- Afterwards only the status (one step along the graph), its time, the
-- confirmation (set once, by the confirmation), the cancellation reason (set
-- once, by the cancellation) and the version (by one) move. A cancellation
-- is refused while finance holds the revision's invoice intent: the intent is
-- held there instead, so finance never invoices a cancelled order.
CREATE OR REPLACE FUNCTION crm_sales_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev record;
    q record;
    deal_account text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'status' - 'statusChangedAt' - 'confirmedAt' - 'confirmationChannel' - 'cancelReasonCode' - 'version' - 'updatedAt')
           IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'statusChangedAt' - 'confirmedAt' - 'confirmationChannel' - 'cancelReasonCode' - 'version' - 'updatedAt') THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_FROZEN: a sales order''s terms are never changed';
        END IF;
        IF NEW."status" = OLD."status" THEN
            IF NEW."version" IS DISTINCT FROM OLD."version" OR NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt"
               OR NEW."confirmationChannel" IS DISTINCT FROM OLD."confirmationChannel"
               OR NEW."cancelReasonCode" IS DISTINCT FROM OLD."cancelReasonCode"
               OR NEW."statusChangedAt" IS DISTINCT FROM OLD."statusChangedAt" THEN
                RAISE EXCEPTION 'CRM_SALES_ORDER_STEP: every step moves the status and the version by one';
            END IF;
            RETURN NEW;
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_STEP: every step moves the status and the version by one';
        END IF;
        IF NOT ((OLD."status" = 'DRAFT' AND NEW."status" IN ('CONFIRMED', 'CANCELLED'))
                OR (OLD."status" = 'CONFIRMED' AND NEW."status" = 'CANCELLED')) THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_GRAPH: a sales order moves from draft to confirmed or cancelled, and from confirmed to cancelled';
        END IF;
        IF OLD."confirmedAt" IS NOT NULL
           AND (NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt" OR NEW."confirmationChannel" IS DISTINCT FROM OLD."confirmationChannel") THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_CONFIRMATION: a confirmation is recorded once and kept';
        END IF;
        IF NEW."status" <> 'CONFIRMED' AND OLD."confirmedAt" IS NULL AND NEW."confirmedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_CONFIRMATION: only a confirmation records one';
        END IF;
        IF NEW."status" = 'CANCELLED' AND EXISTS (
            SELECT 1 FROM "CrmInvoiceIntent" WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId") THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_INVOICE_INTENT: an order finance already has is not cancelled; finance holds its entry instead';
        END IF;
        RETURN NEW;
    END IF;

    SELECT "quoteId", "revisionNumber", "status", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash", "lineCount"
      INTO rev
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF NOT FOUND OR rev."status" IS DISTINCT FROM 'ACCEPTED' THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_NOT_ACCEPTED: only an accepted revision is ordered';
    END IF;
    IF rev."quoteId" IS DISTINCT FROM NEW."quoteId" OR rev."revisionNumber" IS DISTINCT FROM NEW."revisionNumber"
       OR rev."currency" IS DISTINCT FROM NEW."currency" OR rev."netMinor" IS DISTINCT FROM NEW."netMinor"
       OR rev."taxMinor" IS DISTINCT FROM NEW."taxMinor" OR rev."grossMinor" IS DISTINCT FROM NEW."grossMinor"
       OR rev."contentHash" IS DISTINCT FROM NEW."contentHash" OR rev."lineCount" IS DISTINCT FROM NEW."lineCount" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_REVISION: a sales order copies its revision''s quote, number, currency, amounts, content hash and line count';
    END IF;
    SELECT "quoteNumber", "dealId" INTO q
      FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
    SELECT "accountId" INTO deal_account
      FROM "CrmDeal" WHERE "tenantId" = NEW."tenantId" AND "id" = q."dealId";
    IF q."quoteNumber" IS DISTINCT FROM NEW."quoteNumber" OR q."dealId" IS DISTINCT FROM NEW."dealId"
       OR deal_account IS DISTINCT FROM NEW."accountId" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_QUOTE: a sales order names its quote''s number and deal and the deal''s account';
    END IF;
    IF NEW."status" IS DISTINCT FROM 'DRAFT' OR NEW."version" <> 1 OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmationChannel" IS NOT NULL OR NEW."cancelReasonCode" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_FRESH: a sales order starts a draft at version 1';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_sales_order_guard ON "CrmSalesOrder";
CREATE TRIGGER crm_sales_order_guard
    BEFORE INSERT OR UPDATE ON "CrmSalesOrder"
    FOR EACH ROW EXECUTE FUNCTION crm_sales_order_guard();

-- Every line of the revision is on the order, checked when the transaction
-- that opened it commits.
CREATE OR REPLACE FUNCTION crm_sales_order_line_count() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    lines integer;
BEGIN
    SELECT count(*) INTO lines FROM "CrmSalesOrderLine"
     WHERE "tenantId" = NEW."tenantId" AND "orderId" = NEW."id";
    IF lines <> NEW."lineCount" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_LINES: a sales order carries every line of its revision';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS crm_sales_order_line_count ON "CrmSalesOrder";
CREATE CONSTRAINT TRIGGER crm_sales_order_line_count
    AFTER INSERT ON "CrmSalesOrder"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION crm_sales_order_line_count();

-- ─── A line is its revision's line at the same position, written once ──────
CREATE OR REPLACE FUNCTION crm_sales_order_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ord record;
    ql record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_LINE_FROZEN: a sales order''s lines are never changed';
    END IF;
    SELECT "revisionId", "status", "version", "lineCount" INTO ord
      FROM "CrmSalesOrder" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."orderId";
    IF NOT FOUND OR ord."status" IS DISTINCT FROM 'DRAFT' OR ord."version" <> 1 OR NEW."position" > ord."lineCount" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_LINE_OPEN: a sales order''s lines are written when it is opened';
    END IF;
    SELECT "productId", "lineLabel", "unitLabel", "quantity", "netMinor", "taxMinor", "grossMinor" INTO ql
      FROM "CrmQuoteLine" WHERE "tenantId" = NEW."tenantId" AND "revisionId" = ord."revisionId" AND "position" = NEW."position";
    IF NOT FOUND OR ql."productId" IS DISTINCT FROM NEW."productId" OR ql."lineLabel" IS DISTINCT FROM NEW."lineLabel"
       OR ql."unitLabel" IS DISTINCT FROM NEW."unitLabel" OR ql."quantity" IS DISTINCT FROM NEW."quantity"
       OR ql."netMinor" IS DISTINCT FROM NEW."netMinor" OR ql."taxMinor" IS DISTINCT FROM NEW."taxMinor"
       OR ql."grossMinor" IS DISTINCT FROM NEW."grossMinor" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_LINE_REVISION: a sales order line copies its revision''s line at the same position';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_sales_order_line_guard ON "CrmSalesOrderLine";
CREATE TRIGGER crm_sales_order_line_guard
    BEFORE INSERT OR UPDATE ON "CrmSalesOrderLine"
    FOR EACH ROW EXECUTE FUNCTION crm_sales_order_line_guard();

-- ─── An event records the step its order just took, once ───────────────────
-- It names the order's status and version as they stand after the step, a
-- confirmation its channel and time, a cancellation its reason. The one
-- admitted update is a key-rotation sweep re-wrapping the note.
CREATE OR REPLACE FUNCTION crm_sales_order_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ord record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'orderNote') IS DISTINCT FROM (to_jsonb(OLD) - 'orderNote')
           OR (NEW."orderNote" IS DISTINCT FROM OLD."orderNote"
               AND NOT (OLD."orderNote" ~ '^v[12]:' AND NEW."orderNote" ~ '^v2:')) THEN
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
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_sales_order_event_guard ON "CrmSalesOrderEvent";
CREATE TRIGGER crm_sales_order_event_guard
    BEFORE INSERT OR UPDATE ON "CrmSalesOrderEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_sales_order_event_guard();

-- ─── No offer bypasses a required or pending confirmation ──────────────────
-- An invoice intent is refused for a revision whose order is still a draft
-- (any policy), and for a revision with no order that is not cancelled when
-- the workspace requires orders or its order was cancelled. The usecase asks
-- the same under the revision's lock and answers with an exclusion first;
-- this is the database's own refusal for any other writer.
CREATE OR REPLACE FUNCTION crm_invoice_intent_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    live_status text;
    policy text;
BEGIN
    SELECT "status"::text INTO live_status FROM "CrmSalesOrder"
     WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId" AND "status" <> 'CANCELLED';
    IF live_status = 'DRAFT' THEN
        RAISE EXCEPTION 'CRM_INVOICE_INTENT_ORDER_NOT_CONFIRMED: the revision''s order is not confirmed yet';
    END IF;
    IF live_status IS NULL THEN
        SELECT "orderPolicy"::text INTO policy FROM "CrmOrderSettings" WHERE "tenantId" = NEW."tenantId";
        IF policy = 'ORDER_REQUIRED' THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_ORDER_REQUIRED: the workspace hands quotes to finance through a confirmed order';
        END IF;
        IF EXISTS (SELECT 1 FROM "CrmSalesOrder"
                    WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId" AND "status" = 'CANCELLED') THEN
            RAISE EXCEPTION 'CRM_INVOICE_INTENT_ORDER_CANCELLED: the revision''s order was cancelled';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_invoice_intent_order_guard ON "CrmInvoiceIntent";
CREATE TRIGGER crm_invoice_intent_order_guard
    BEFORE INSERT ON "CrmInvoiceIntent"
    FOR EACH ROW EXECUTE FUNCTION crm_invoice_intent_order_guard();

-- None is deleted by the application. A tenant purge, run by the owning
-- role's referential actions, removes them with their revision.
DO $$
DECLARE
    t text;
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        FOREACH t IN ARRAY ARRAY['CrmOrderSettings', 'CrmSalesOrder', 'CrmSalesOrderLine', 'CrmSalesOrderEvent'] LOOP
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
            EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
        END LOOP;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on the quote tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmOrderSettings', 'CrmSalesOrder', 'CrmSalesOrderLine', 'CrmSalesOrderEvent'] LOOP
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
