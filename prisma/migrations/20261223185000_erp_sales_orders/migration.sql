-- Inflect Business P25.3a: ERP outlets, sales orders and delivery outcomes.
--
-- A sales order is written once as a draft and confirmed. What each line has
-- dispatched, delivered and taken back is moved only by the triggers here,
-- from the stock journal's lines (`erp_sales_order_apply_line`) and from the
-- recorded outcomes (`erp_delivery_outcome_apply`), so nothing sends out more
-- than was ordered and an approved reversal takes the figures back.

-- CreateEnum
CREATE TYPE "ErpSalesOrderStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ErpDeliveryOutcomeKind" AS ENUM ('DELIVERED', 'UNDELIVERED');

-- CreateTable
CREATE TABLE "ErpOutlet" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "outletRef" TEXT NOT NULL,
    "outletLabel" TEXT NOT NULL,
    "shopId" TEXT,
    "alternativeRegimeFrom" DATE,
    "alternativeRegimeTo" DATE,
    "status" "ErpRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpOutlet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpSalesOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderNumber" INTEGER NOT NULL,
    "customerId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "customerOrderRef" TEXT,
    "outletId" TEXT,
    "outletRef" TEXT,
    "outletShopId" TEXT,
    "orderedDay" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "ErpSalesOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "lineCount" INTEGER NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "confirmedByUserId" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "cancelCode" TEXT,
    "cancelledByUserId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSalesOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpSalesOrderLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "quantityText" TEXT NOT NULL,
    "baseQuantity" DECIMAL(20,6) NOT NULL,
    "unitPrice" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "vatRateBp" INTEGER NOT NULL,
    "dispatchedQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "deliveredQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "returnedQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "undeliveredQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,

    CONSTRAINT "ErpSalesOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeliveryOutcome" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "outletId" TEXT,
    "outcome" "ErpDeliveryOutcomeKind" NOT NULL,
    "outcomeDay" DATE NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeliveryOutcome_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ErpOutlet_tenantId_id_key" ON "ErpOutlet"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOutlet_tenantId_outletRef_key" ON "ErpOutlet"("tenantId", "outletRef");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOutlet_tenantId_shopId_key" ON "ErpOutlet"("tenantId", "shopId");

-- CreateIndex
CREATE INDEX "ErpSalesOrder_tenantId_status_createdAt_idx" ON "ErpSalesOrder"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ErpSalesOrder_tenantId_customerId_createdAt_idx" ON "ErpSalesOrder"("tenantId", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "ErpSalesOrder_tenantId_outletId_idx" ON "ErpSalesOrder"("tenantId", "outletId");

-- CreateIndex
CREATE INDEX "ErpSalesOrder_tenantId_customerOrderRef_idx" ON "ErpSalesOrder"("tenantId", "customerOrderRef");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrder_tenantId_id_key" ON "ErpSalesOrder"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrder_tenantId_orderNumber_key" ON "ErpSalesOrder"("tenantId", "orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrder_tenantId_commandId_key" ON "ErpSalesOrder"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpSalesOrderLine_tenantId_itemId_idx" ON "ErpSalesOrderLine"("tenantId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrderLine_tenantId_id_key" ON "ErpSalesOrderLine"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrderLine_tenantId_orderId_lineNo_key" ON "ErpSalesOrderLine"("tenantId", "orderId", "lineNo");

-- CreateIndex
CREATE INDEX "ErpDeliveryOutcome_tenantId_orderId_idx" ON "ErpDeliveryOutcome"("tenantId", "orderId");

-- CreateIndex
CREATE INDEX "ErpDeliveryOutcome_tenantId_outletId_outcomeDay_idx" ON "ErpDeliveryOutcome"("tenantId", "outletId", "outcomeDay");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeliveryOutcome_tenantId_id_key" ON "ErpDeliveryOutcome"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeliveryOutcome_tenantId_movementId_key" ON "ErpDeliveryOutcome"("tenantId", "movementId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeliveryOutcome_tenantId_commandId_key" ON "ErpDeliveryOutcome"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "ErpOutlet" ADD CONSTRAINT "ErpOutlet_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSalesOrder" ADD CONSTRAINT "ErpSalesOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSalesOrderLine" ADD CONSTRAINT "ErpSalesOrderLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSalesOrderLine" ADD CONSTRAINT "ErpSalesOrderLine_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "ErpSalesOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeliveryOutcome" ADD CONSTRAINT "ErpDeliveryOutcome_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeliveryOutcome" ADD CONSTRAINT "ErpDeliveryOutcome_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "ErpSalesOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Every column that may be NULL is asked for by name: a CHECK admits NULL.
ALTER TABLE "ErpOutlet" ADD CONSTRAINT "ErpOutlet_shape"
    CHECK ("outletRef" ~ '^[A-Za-z0-9._:/-]{1,60}$'
       AND char_length("outletLabel") BETWEEN 1 AND 120
       AND ("shopId" IS NULL OR "shopId" ~ '^[A-Za-z0-9-]{1,40}$')
       AND ("alternativeRegimeFrom" IS NULL OR "shopId" IS NOT NULL)
       AND ("alternativeRegimeTo" IS NULL OR ("alternativeRegimeFrom" IS NOT NULL AND "alternativeRegimeTo" >= "alternativeRegimeFrom"))
       AND "version" >= 1);

ALTER TABLE "ErpSalesOrder" ADD CONSTRAINT "ErpSalesOrder_shape"
    CHECK ("orderNumber" >= 1
       AND "currency" ~ '^[A-Z]{3}$'
       AND "version" >= 1
       AND "lineCount" BETWEEN 1 AND 100
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND ("customerOrderRef" IS NULL OR char_length("customerOrderRef") BETWEEN 1 AND 100)
       AND (("outletId" IS NULL) = ("outletRef" IS NULL))
       AND ("outletShopId" IS NULL OR "outletId" IS NOT NULL)
       AND (("confirmedByUserId" IS NULL) = ("confirmedAt" IS NULL))
       AND (("cancelCode" IS NULL) = ("cancelledAt" IS NULL) AND ("cancelCode" IS NULL) = ("cancelledByUserId" IS NULL))
       AND ("cancelCode" IS NULL OR "cancelCode" IN ('CUSTOMER_CANCELLED', 'NOT_IN_STOCK', 'DUPLICATE', 'ENTERED_IN_ERROR', 'OTHER'))
       AND (("status" = 'CANCELLED') = ("cancelCode" IS NOT NULL))
       AND ("status" <> 'DRAFT' OR "confirmedAt" IS NULL)
       AND ("status" NOT IN ('CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED') OR "confirmedAt" IS NOT NULL));

-- Never more kept out than was ordered; what came back undelivered was never
-- delivered, and what a customer brought back was.
ALTER TABLE "ErpSalesOrderLine" ADD CONSTRAINT "ErpSalesOrderLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 100
       AND char_length("itemSku") >= 1
       AND char_length("unitCode") BETWEEN 1 AND 20
       AND "quantityText" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND "unitPrice" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND "baseQuantity" > 0
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "vatRateBp" BETWEEN 0 AND 10000
       AND "dispatchedQuantity" >= 0 AND "deliveredQuantity" >= 0
       AND "returnedQuantity" >= 0 AND "undeliveredQuantity" >= 0
       AND "dispatchedQuantity" - "undeliveredQuantity" <= "baseQuantity"
       AND "deliveredQuantity" + "undeliveredQuantity" <= "dispatchedQuantity"
       AND "returnedQuantity" <= "deliveredQuantity");

ALTER TABLE "ErpDeliveryOutcome" ADD CONSTRAINT "ErpDeliveryOutcome_shape"
    CHECK ("commandHash" ~ '^[0-9a-f]{64}$' AND char_length("commandId") BETWEEN 8 AND 200);

-- ─── An outlet ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_outlet_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_OUTLET_FIXED: a change moves the version by one';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."outletRef" <> OLD."outletRef"
       OR (OLD."shopId" IS NOT NULL AND NEW."shopId" IS DISTINCT FROM OLD."shopId") THEN
        RAISE EXCEPTION 'ERP_OUTLET_FIXED: an outlet keeps its reference and its shop number';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_outlet_guard ON "ErpOutlet";
CREATE TRIGGER erp_outlet_guard BEFORE UPDATE ON "ErpOutlet"
    FOR EACH ROW EXECUTE FUNCTION erp_outlet_guard();

-- ─── A sales order's life ──────────────────────────────────────────────────
-- What it says is written once. The dispatching statuses are written by the
-- stock journal alone (`erp_sales_order_apply_line`, one trigger level down).
CREATE OR REPLACE FUNCTION erp_sales_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    writes text[];
    dispatching "ErpSalesOrderStatus"[] := ARRAY['CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED']::"ErpSalesOrderStatus"[];
    lines_found bigint;
    lines_net bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: an order is written as a draft';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpCustomer" c WHERE c."id" = NEW."customerId" AND c."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: the customer is not this workspace''s';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpWarehouse" w WHERE w."id" = NEW."warehouseId" AND w."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: the warehouse is not this workspace''s';
        END IF;
        IF NEW."outletId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ErpOutlet" u WHERE u."id" = NEW."outletId" AND u."tenantId" = NEW."tenantId"
               AND u."outletRef" = NEW."outletRef" AND u."shopId" IS NOT DISTINCT FROM NEW."outletShopId") THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: the outlet is not this workspace''s, as it reads';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: a change moves the version by one';
    END IF;

    IF pg_trigger_depth() > 1 THEN
        -- The stock journal and the outcomes: only how much of it went out.
        IF (to_jsonb(NEW) - 'status' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'version')
           OR NOT (OLD."status" = ANY (dispatching) AND NEW."status" = ANY (dispatching)) THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_STATE: a dispatch moves only how much of an order went out';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" = 'DRAFT' AND NEW."status" = 'CONFIRMED' THEN
        writes := ARRAY['confirmedByUserId', 'confirmedAt'];
        SELECT count(*), COALESCE(sum(l."netMinor"), 0) INTO lines_found, lines_net
          FROM "ErpSalesOrderLine" l WHERE l."tenantId" = NEW."tenantId" AND l."orderId" = NEW."id";
        IF lines_found <> NEW."lineCount" OR lines_net <> NEW."netMinor" THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: the order''s lines are not what it says';
        END IF;
    ELSIF OLD."status" IN ('DRAFT', 'CONFIRMED') AND NEW."status" = 'CANCELLED' THEN
        writes := ARRAY['cancelCode', 'cancelledByUserId', 'cancelledAt'];
        IF EXISTS (SELECT 1 FROM "ErpStockReservation" r
                    WHERE r."tenantId" = NEW."tenantId" AND r."sourceKind" = 'SALES_ORDER' AND r."sourceId" = NEW."id"
                      AND r."quantity" > r."consumed" + r."released") THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_RESERVED: stock is still reserved for this order';
        END IF;
    ELSE
        RAISE EXCEPTION 'ERP_SALES_ORDER_STATE: an order that is % does not become %', OLD."status", NEW."status";
    END IF;
    IF (to_jsonb(NEW) - writes - 'status' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - writes - 'status' - 'version') THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: what an order says is written once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_sales_order_guard ON "ErpSalesOrder";
CREATE TRIGGER erp_sales_order_guard BEFORE INSERT OR UPDATE ON "ErpSalesOrder"
    FOR EACH ROW EXECUTE FUNCTION erp_sales_order_guard();

CREATE OR REPLACE FUNCTION erp_sales_order_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    counters text[] := ARRAY['dispatchedQuantity', 'deliveredQuantity', 'returnedQuantity', 'undeliveredQuantity'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."dispatchedQuantity" <> 0 OR NEW."deliveredQuantity" <> 0 OR NEW."returnedQuantity" <> 0 OR NEW."undeliveredQuantity" <> 0 THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_LINE_FIXED: nothing went out on a new line';
        END IF;
        -- Held until the line is committed, so a confirmation beside it waits.
        PERFORM 1 FROM "ErpSalesOrder" o
          WHERE o."id" = NEW."orderId" AND o."tenantId" = NEW."tenantId" AND o."status" = 'DRAFT' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_LINE_FIXED: lines are written with a draft';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i WHERE i."id" = NEW."itemId" AND i."tenantId" = NEW."tenantId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_LINE_FIXED: the item is not goods of this workspace';
        END IF;
        RETURN NEW;
    END IF;
    IF pg_trigger_depth() < 2 OR (to_jsonb(NEW) - counters) IS DISTINCT FROM (to_jsonb(OLD) - counters) THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_LINE_FIXED: a line is written once; the stock journal keeps what went out';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_sales_order_line_guard ON "ErpSalesOrderLine";
CREATE TRIGGER erp_sales_order_line_guard BEFORE INSERT OR UPDATE ON "ErpSalesOrderLine"
    FOR EACH ROW EXECUTE FUNCTION erp_sales_order_line_guard();

-- ─── What the stock journal does to an order ───────────────────────────────
-- Fired AFTER INSERT on each "ErpStockMovementLine" of a SALES_ORDER movement
-- and of the CORRECTION that reverses one. The order's row is locked first, so
-- two movements of one order take turns, and so does a cancellation.
CREATE OR REPLACE FUNCTION erp_sales_order_apply_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    reversed_id text;
    o record;
    l record;
    held numeric;
    next_status "ErpSalesOrderStatus";
BEGIN
    SELECT m."id" AS id, m."kind"::text AS kind, m."sourceKind"::text AS source_kind, m."sourceId" AS source_id, m."reversesMovementId" AS reverses_id
      INTO mv FROM "ErpStockMovement" m WHERE m."id" = NEW."movementId" AND m."tenantId" = NEW."tenantId";
    IF mv.kind = 'CORRECTION' THEN
        IF mv.reverses_id IS NULL THEN
            RETURN NULL;
        END IF;
        reversed_id := mv.reverses_id;
        SELECT m."id" AS id, m."kind"::text AS kind, m."sourceKind"::text AS source_kind, m."sourceId" AS source_id, m."reversesMovementId" AS reverses_id
          INTO mv FROM "ErpStockMovement" m WHERE m."id" = reversed_id AND m."tenantId" = NEW."tenantId";
    END IF;
    IF mv.source_kind IS DISTINCT FROM 'SALES_ORDER' THEN
        RETURN NULL;
    END IF;

    SELECT so."id", so."status", so."warehouseId" INTO o
      FROM "ErpSalesOrder" so WHERE so."id" = mv.source_id AND so."tenantId" = NEW."tenantId" FOR UPDATE;
    SELECT sl."id", sl."itemId", sl."baseQuantity" AS base, sl."dispatchedQuantity" AS sent, sl."deliveredQuantity" AS delivered,
           sl."returnedQuantity" AS returned, sl."undeliveredQuantity" AS undelivered INTO l
      FROM "ErpSalesOrderLine" sl
     WHERE sl."id" = NEW."sourceLineId" AND sl."tenantId" = NEW."tenantId" AND sl."orderId" = mv.source_id
       FOR UPDATE;
    IF o."id" IS NULL OR l."id" IS NULL OR l."itemId" <> NEW."itemId" OR o."warehouseId" <> NEW."warehouseId" THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_SOURCE: the movement line names no line of its order for that item and warehouse';
    END IF;
    IF o."status" NOT IN ('CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED') THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_NOT_OPEN: no stock moves for an order that is %', o."status";
    END IF;

    IF mv.kind = 'RESERVATION' THEN
        -- Everything held or gone for this line, this line's own reservation aside.
        SELECT COALESCE(sum(r."quantity" - r."consumed" - r."released"), 0) INTO held
          FROM "ErpStockReservation" r
         WHERE r."tenantId" = NEW."tenantId" AND r."sourceKind" = 'SALES_ORDER' AND r."sourceId" = o."id"
           AND r."sourceLineId" = l."id" AND r."movementLineId" <> NEW."id";
        IF held + NEW."reservedDelta" + l.sent - l.undelivered > l.base THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_OVER_RESERVED: more would be reserved than is left to send';
        END IF;
        RETURN NULL;
    ELSIF mv.kind = 'RELEASE' THEN
        RETURN NULL;
    ELSIF mv.kind NOT IN ('DISPATCH', 'CUSTOMER_RETURN', 'UNDELIVERED_RETURN') THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_SOURCE: a sales order does not make a % movement', mv.kind;
    END IF;

    IF reversed_id IS NULL AND mv.kind = 'DISPATCH' AND NOT EXISTS (
        SELECT 1 FROM "ErpStockReservation" r
         WHERE r."id" = NEW."reservationId" AND r."tenantId" = NEW."tenantId" AND r."sourceKind" = 'SALES_ORDER'
           AND r."sourceId" = o."id" AND r."sourceLineId" = l."id") THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_SOURCE: an order sends out only what is reserved for that line';
    END IF;
    IF reversed_id IS NOT NULL AND mv.kind = 'DISPATCH' AND EXISTS (
        SELECT 1 FROM "ErpDeliveryOutcome" d WHERE d."tenantId" = NEW."tenantId" AND d."movementId" = reversed_id) THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_OUTCOME_RECORDED: what became of this dispatch is recorded, so it is not reversed';
    END IF;

    -- Goods come back only as the lot or the serial that went out on this line.
    IF NEW."onHandDelta" > 0 AND (
        SELECT COALESCE(sum(x."onHandDelta"), 0) FROM "ErpStockMovementLine" x
         WHERE x."tenantId" = NEW."tenantId" AND x."sourceLineId" = l."id"
           AND x."lotId" IS NOT DISTINCT FROM NEW."lotId" AND x."serialId" IS NOT DISTINCT FROM NEW."serialId") > 0 THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_OVER_RETURN: more would come back than went out on this line';
    END IF;

    IF mv.kind = 'DISPATCH' THEN
        l.sent := l.sent - NEW."onHandDelta";
    ELSIF mv.kind = 'CUSTOMER_RETURN' THEN
        l.returned := l.returned + NEW."onHandDelta";
    ELSE
        l.undelivered := l.undelivered + NEW."onHandDelta";
    END IF;
    IF l.sent - l.undelivered > l.base THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_OVER_DISPATCH: more would go out than was ordered';
    END IF;
    IF l.returned > l.delivered THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_NOT_DELIVERED: a customer returns only what was recorded as delivered';
    END IF;
    IF l.sent < 0 OR l.returned < 0 OR l.undelivered < 0 OR l.delivered + l.undelivered > l.sent THEN
        RAISE EXCEPTION 'ERP_SALES_ORDER_OVER_RETURN: more would come back than went out on this line';
    END IF;
    UPDATE "ErpSalesOrderLine"
       SET "dispatchedQuantity" = l.sent, "returnedQuantity" = l.returned, "undeliveredQuantity" = l.undelivered
     WHERE "id" = l."id";

    SELECT CASE
             WHEN bool_and(sl."dispatchedQuantity" - sl."undeliveredQuantity" >= sl."baseQuantity") THEN 'DISPATCHED'
             WHEN bool_or(sl."dispatchedQuantity" > sl."undeliveredQuantity") THEN 'PARTIALLY_DISPATCHED'
             ELSE 'CONFIRMED'
           END::"ErpSalesOrderStatus"
      INTO next_status
      FROM "ErpSalesOrderLine" sl WHERE sl."tenantId" = NEW."tenantId" AND sl."orderId" = o."id";
    UPDATE "ErpSalesOrder" SET "status" = next_status, "version" = "version" + 1 WHERE "id" = o."id";
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_sales_order_apply_line ON "ErpStockMovementLine";
CREATE TRIGGER erp_sales_order_apply_line AFTER INSERT ON "ErpStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_sales_order_apply_line();

-- ─── What became of a dispatch ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_delivery_outcome_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m record;
    o record;
    moved record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_DELIVERY_OUTCOME_FIXED: an outcome is recorded once';
    END IF;
    SELECT so."id", so."outletId" INTO o
      FROM "ErpSalesOrder" so WHERE so."id" = NEW."orderId" AND so."tenantId" = NEW."tenantId" FOR UPDATE;
    SELECT x."id", x."occurredAt" INTO m
      FROM "ErpStockMovement" x
     WHERE x."id" = NEW."movementId" AND x."tenantId" = NEW."tenantId"
       AND x."kind" = 'DISPATCH' AND x."sourceKind" = 'SALES_ORDER' AND x."sourceId" = NEW."orderId";
    IF o."id" IS NULL OR m."id" IS NULL OR NEW."outletId" IS DISTINCT FROM o."outletId" THEN
        RAISE EXCEPTION 'ERP_DELIVERY_OUTCOME_FIXED: an outcome is about a dispatch of its order, at its outlet';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpStockMovement" r WHERE r."tenantId" = NEW."tenantId" AND r."reversesMovementId" = NEW."movementId") THEN
        RAISE EXCEPTION 'ERP_DELIVERY_OUTCOME_REVERSED: that dispatch was reversed';
    END IF;
    IF NEW."outcomeDay" < (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Sofia')::date
       OR NEW."outcomeDay" > (now() AT TIME ZONE 'Europe/Sofia')::date THEN
        RAISE EXCEPTION 'ERP_DELIVERY_OUTCOME_DAY: an outcome is dated from its dispatch to today';
    END IF;
    IF NEW."outcome" = 'DELIVERED' THEN
        FOR moved IN
            SELECT ml."sourceLineId" AS line_id, -sum(ml."onHandDelta") AS quantity
              FROM "ErpStockMovementLine" ml
             WHERE ml."tenantId" = NEW."tenantId" AND ml."movementId" = NEW."movementId"
             GROUP BY ml."sourceLineId" ORDER BY ml."sourceLineId"
        LOOP
            PERFORM 1 FROM "ErpSalesOrderLine" sl
              WHERE sl."id" = moved.line_id AND sl."deliveredQuantity" + moved.quantity + sl."undeliveredQuantity" > sl."dispatchedQuantity";
            IF FOUND THEN
                RAISE EXCEPTION 'ERP_DELIVERY_OUTCOME_CAME_BACK: goods of this dispatch came back undelivered';
            END IF;
            UPDATE "ErpSalesOrderLine" SET "deliveredQuantity" = "deliveredQuantity" + moved.quantity WHERE "id" = moved.line_id;
        END LOOP;
    END IF;
    UPDATE "ErpSalesOrder" SET "version" = "version" + 1 WHERE "id" = o."id";
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_delivery_outcome_apply ON "ErpDeliveryOutcome";
CREATE TRIGGER erp_delivery_outcome_apply AFTER INSERT OR UPDATE ON "ErpDeliveryOutcome"
    FOR EACH ROW EXECUTE FUNCTION erp_delivery_outcome_apply();

-- Orders and outcomes are accounting records: the application deletes none.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpOutlet", "ErpSalesOrder", "ErpSalesOrderLine" TO app_user;
        GRANT SELECT, INSERT ON "ErpDeliveryOutcome" TO app_user;
        REVOKE UPDATE ON "ErpDeliveryOutcome" FROM app_user;
        REVOKE DELETE ON "ErpOutlet", "ErpSalesOrder", "ErpSalesOrderLine", "ErpDeliveryOutcome" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpOutlet', 'ErpSalesOrder', 'ErpSalesOrderLine', 'ErpDeliveryOutcome']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
