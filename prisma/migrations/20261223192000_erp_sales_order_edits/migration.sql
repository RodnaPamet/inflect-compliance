-- Editing a sales order while it is a draft (Inflect Business P25.3d2).
--
-- An order's lines are written once and the application deletes none, so an
-- edit writes the order's whole content again as its next `revision`, as a
-- purchase order's draft is edited. Only the current revision's lines are the
-- order's: they are what is confirmed, reserved, sent and invoiced. A draft
-- holds no stock, so no movement names a line of an earlier revision, and
-- `erp_sales_order_apply_line` refuses one that would.
--
-- Every order and line written before this migration is revision 1.

-- AlterTable
ALTER TABLE "ErpSalesOrder" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "ErpSalesOrderLine" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- DropIndex
DROP INDEX "ErpSalesOrderLine_tenantId_orderId_lineNo_key";

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrderLine_tenantId_orderId_revision_lineNo_key" ON "ErpSalesOrderLine"("tenantId", "orderId", "revision", "lineNo");

ALTER TABLE "ErpSalesOrder" ADD CONSTRAINT "ErpSalesOrder_revision" CHECK ("revision" >= 1);
ALTER TABLE "ErpSalesOrderLine" ADD CONSTRAINT "ErpSalesOrderLine_revision" CHECK ("revision" >= 1);

-- ─── A sales order's life ──────────────────────────────────────────────────
-- As before, with one more step: a draft edited. The dispatching statuses are
-- still written by the stock journal alone (`erp_sales_order_apply_line`).
CREATE OR REPLACE FUNCTION erp_sales_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    writes text[];
    dispatching "ErpSalesOrderStatus"[] := ARRAY['CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED']::"ErpSalesOrderStatus"[];
    lines_found bigint;
    lines_net bigint;
BEGIN
    -- What a draft names is this workspace's, when it is written and when it is edited.
    IF TG_OP = 'INSERT' OR (OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT') THEN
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
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."revision" <> 1 THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: an order is written as a draft';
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

    IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
        -- An edit writes the whole order again as the next revision; the lines
        -- of the earlier one stay, and nothing reads them as the order's.
        writes := ARRAY['customerId', 'warehouseId', 'customerOrderRef', 'outletId', 'outletRef', 'outletShopId', 'orderedDay',
                        'currency', 'revision', 'lineCount', 'netMinor'];
        IF NEW."revision" <> OLD."revision" + 1 THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: an edit writes the next revision';
        END IF;
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'CONFIRMED' THEN
        writes := ARRAY['confirmedByUserId', 'confirmedAt'];
        SELECT count(*), COALESCE(sum(l."netMinor"), 0) INTO lines_found, lines_net
          FROM "ErpSalesOrderLine" l WHERE l."tenantId" = NEW."tenantId" AND l."orderId" = NEW."id" AND l."revision" = NEW."revision";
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
        RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: what an order says is fixed once it leaves the draft';
    END IF;
    RETURN NEW;
END;
$$;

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
          WHERE o."id" = NEW."orderId" AND o."tenantId" = NEW."tenantId" AND o."status" = 'DRAFT'
            AND o."revision" = NEW."revision" FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_LINE_FIXED: lines are written with a draft''s current revision';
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

-- As before, reading only the lines of the order's current revision.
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

    SELECT so."id", so."status", so."warehouseId", so."revision" INTO o
      FROM "ErpSalesOrder" so WHERE so."id" = mv.source_id AND so."tenantId" = NEW."tenantId" FOR UPDATE;
    SELECT sl."id", sl."itemId", sl."baseQuantity" AS base, sl."dispatchedQuantity" AS sent, sl."deliveredQuantity" AS delivered,
           sl."returnedQuantity" AS returned, sl."undeliveredQuantity" AS undelivered INTO l
      FROM "ErpSalesOrderLine" sl
     WHERE sl."id" = NEW."sourceLineId" AND sl."tenantId" = NEW."tenantId" AND sl."orderId" = mv.source_id
        AND sl."revision" = o."revision"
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
      FROM "ErpSalesOrderLine" sl WHERE sl."tenantId" = NEW."tenantId" AND sl."orderId" = o."id" AND sl."revision" = o."revision";
    UPDATE "ErpSalesOrder" SET "status" = next_status, "version" = "version" + 1 WHERE "id" = o."id";
    RETURN NULL;
END;
$$;
