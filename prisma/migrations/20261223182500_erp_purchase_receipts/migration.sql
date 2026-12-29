-- Inflect Business P25.2a2: a purchase order follows what the stock journal
-- receives and sends back.
--
-- 20261223181000 wrote erp_purchase_order_apply_line() before the journal's
-- tables existed. It is completed here against them, and attached:
--
--   * an undone movement's line is found through the line it undoes, so what
--     a correction says about itself never decides which order line moves;
--   * nothing puts more on a line than was ordered plus the workspace's
--     tolerance, undoing a return included;
--   * goods come in, and go back, at the order's own warehouse;
--   * whether an order still takes a delivery is asked once per delivery, at
--     the movement itself: its own first line may complete the order, and the
--     next line of the same delivery (another lot, within the tolerance) is
--     still part of it.
--
-- It locks the order's row, so a caller takes that row BEFORE the movement
-- number (stock-journal.ts states the order of the locks).
CREATE OR REPLACE FUNCTION erp_purchase_order_apply_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    order_line_id text := NEW."sourceLineId";
    o record;
    l record;
    tolerance_bp integer;
    received numeric;
    returned numeric;
    next_status "ErpPurchaseOrderStatus";
BEGIN
    IF NEW."kind"::text NOT IN ('RECEIPT', 'SUPPLIER_RETURN', 'CORRECTION') THEN
        RETURN NULL;
    END IF;
    SELECT m."kind"::text AS kind, m."sourceKind"::text AS source_kind, m."sourceId" AS source_id, m."reversesMovementId" AS reverses_id
      INTO mv FROM "ErpStockMovement" m WHERE m."id" = NEW."movementId" AND m."tenantId" = NEW."tenantId";
    IF mv.kind = 'CORRECTION' THEN
        IF mv.reverses_id IS NULL THEN
            RETURN NULL;
        END IF;
        SELECT m."kind"::text AS kind, m."sourceKind"::text AS source_kind, m."sourceId" AS source_id, m."reversesMovementId" AS reverses_id
          INTO mv FROM "ErpStockMovement" m WHERE m."id" = mv.reverses_id AND m."tenantId" = NEW."tenantId";
        SELECT u."sourceLineId" INTO order_line_id
          FROM "ErpStockMovementLine" u WHERE u."id" = NEW."reversesLineId" AND u."tenantId" = NEW."tenantId";
    END IF;
    IF mv.source_kind IS DISTINCT FROM 'PURCHASE_ORDER' OR mv.kind NOT IN ('RECEIPT', 'SUPPLIER_RETURN') THEN
        RETURN NULL;
    END IF;

    SELECT po."id", po."status", po."revision", po."warehouseId" INTO o
      FROM "ErpPurchaseOrder" po WHERE po."id" = mv.source_id AND po."tenantId" = NEW."tenantId" FOR UPDATE;
    SELECT pl."id", pl."itemId", pl."baseQuantity", pl."receivedQuantity", pl."returnedQuantity" INTO l
      FROM "ErpPurchaseOrderLine" pl
     WHERE pl."id" = order_line_id AND pl."tenantId" = NEW."tenantId" AND pl."orderId" = mv.source_id AND pl."revision" = o."revision"
       FOR UPDATE;
    IF o."id" IS NULL OR l."id" IS NULL OR l."itemId" <> NEW."itemId" THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_SOURCE: the movement line names no line of its order for that item';
    END IF;
    IF o."warehouseId" <> NEW."warehouseId" THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_SOURCE: the order is delivered to another warehouse';
    END IF;
    IF NEW."kind"::text = 'RECEIPT' AND o."status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED') THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_NOT_OPEN: nothing is received on an order that is %', o."status";
    END IF;

    received := l."receivedQuantity" + CASE WHEN mv.kind = 'RECEIPT' THEN NEW."onHandDelta" ELSE 0 END;
    returned := l."returnedQuantity" - CASE WHEN mv.kind = 'SUPPLIER_RETURN' THEN NEW."onHandDelta" ELSE 0 END;
    IF returned > received THEN
        IF mv.kind = 'RECEIPT' THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_RETURNED: what was sent back to the supplier was received on this line';
        END IF;
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_OVER_RETURN: more would be sent back than was received';
    END IF;
    IF NEW."onHandDelta" > 0 THEN
        SELECT p."quantityToleranceBp" INTO tolerance_bp FROM "ErpPurchasingPolicy" p WHERE p."tenantId" = NEW."tenantId";
        IF (received - returned) * 10000 > l."baseQuantity" * (10000 + COALESCE(tolerance_bp, 0)) THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_OVER_RECEIPT: more would be kept than was ordered';
        END IF;
    END IF;
    UPDATE "ErpPurchaseOrderLine" SET "receivedQuantity" = received, "returnedQuantity" = returned WHERE "id" = l."id";

    next_status := o."status";
    IF o."status" IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED') THEN
        SELECT CASE
                 WHEN bool_and(pl."receivedQuantity" - pl."returnedQuantity" >= pl."baseQuantity") THEN 'RECEIVED'
                 WHEN bool_or(pl."receivedQuantity" > 0) THEN 'PARTIALLY_RECEIVED'
                 ELSE 'APPROVED'
               END::"ErpPurchaseOrderStatus"
          INTO next_status
          FROM "ErpPurchaseOrderLine" pl
         WHERE pl."tenantId" = NEW."tenantId" AND pl."orderId" = o."id" AND pl."revision" = o."revision";
    END IF;
    UPDATE "ErpPurchaseOrder" SET "status" = next_status, "version" = "version" + 1 WHERE "id" = o."id";
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS erp_purchase_order_apply_line ON "ErpStockMovementLine";
CREATE TRIGGER erp_purchase_order_apply_line AFTER INSERT ON "ErpStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_apply_line();

CREATE OR REPLACE FUNCTION erp_purchase_order_open_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    order_status "ErpPurchaseOrderStatus";
BEGIN
    SELECT po."status" INTO order_status
      FROM "ErpPurchaseOrder" po WHERE po."id" = NEW."sourceId" AND po."tenantId" = NEW."tenantId" FOR UPDATE;
    IF order_status IS NULL THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_SOURCE: the movement names no purchase order of this workspace';
    END IF;
    IF NEW."kind"::text = 'RECEIPT' AND order_status NOT IN ('APPROVED', 'PARTIALLY_RECEIVED') THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_NOT_OPEN: nothing is received on an order that is %', order_status;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS erp_purchase_order_open_guard ON "ErpStockMovement";
CREATE TRIGGER erp_purchase_order_open_guard BEFORE INSERT ON "ErpStockMovement"
    FOR EACH ROW WHEN (NEW."sourceKind" = 'PURCHASE_ORDER') EXECUTE FUNCTION erp_purchase_order_open_guard();
