-- Who confirms a sales order, and closing one whose remainder is not wanted
-- (Inflect Business P25.3e; owner decision 2026-12-22: "Editors enter and
-- confirm unless admins enable second approver").
--
-- 1. The workspace's rule, off by default, beside its other purchasing and
--    inventory settings. While it is on, whoever wrote the order or its
--    current revision does not confirm it. The confirmation records the rule
--    it was made under, and the trigger holds both.
-- 2. CLOSED is final for reserving and dispatching. What was sent may still
--    come back, and what became of it may still be recorded.

-- AlterTable
ALTER TABLE "ErpPurchasingPolicy" ADD COLUMN     "salesOrderSecondPerson" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ErpSalesOrder" ADD COLUMN     "closeCode" TEXT,
ADD COLUMN     "closeCommandHash" TEXT,
ADD COLUMN     "closeCommandId" TEXT,
ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "closedByUserId" TEXT,
ADD COLUMN     "confirmRule" TEXT,
ADD COLUMN     "orderClosingNote" TEXT,
ADD COLUMN     "revisedByUserId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ErpSalesOrder_tenantId_closeCommandId_key" ON "ErpSalesOrder"("tenantId", "closeCommandId");

-- Every column that may be NULL is asked for by name: a CHECK admits NULL.
ALTER TABLE "ErpSalesOrder" ADD CONSTRAINT "ErpSalesOrder_confirm_shape"
    CHECK (("confirmRule" IS NULL) = ("confirmedAt" IS NULL)
       AND ("confirmRule" IS NULL OR "confirmRule" IN ('AUTHOR_ALLOWED', 'SECOND_PERSON'))
       AND ("revision" = 1) = ("revisedByUserId" IS NULL));

ALTER TABLE "ErpSalesOrder" ADD CONSTRAINT "ErpSalesOrder_close_shape"
    CHECK (("status" = 'CLOSED') = ("closeCode" IS NOT NULL)
       AND ("closeCode" IS NULL) = ("closedByUserId" IS NULL)
       AND ("closeCode" IS NULL) = ("closedAt" IS NULL)
       AND ("closeCode" IS NULL) = ("closeCommandId" IS NULL)
       AND ("closeCode" IS NULL) = ("closeCommandHash" IS NULL)
       AND ("closeCode" IS NULL OR "closeCode" IN ('NOT_WANTED', 'NOT_AVAILABLE', 'OTHER'))
       AND ("closeCode" IS NOT NULL OR "orderClosingNote" IS NULL)
       AND ("closeCode" IS NULL OR "closeCode" <> 'OTHER' OR "orderClosingNote" IS NOT NULL)
       AND ("orderClosingNote" IS NULL OR "orderClosingNote" ~ '[^[:space:]]')
       AND ("closeCommandHash" IS NULL OR "closeCommandHash" ~ '^[0-9a-f]{64}$')
       AND ("closeCommandId" IS NULL OR char_length("closeCommandId") BETWEEN 8 AND 200)
       AND ("status" <> 'CLOSED' OR "confirmedAt" IS NOT NULL));

-- ─── A change of the rule waits for the confirmations in flight ────────────
CREATE OR REPLACE FUNCTION erp_sales_confirm_rule_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW."salesOrderSecondPerson" IS DISTINCT FROM OLD."salesOrderSecondPerson" THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-sales-confirm-rule:' || NEW."tenantId"));
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_sales_confirm_rule_lock ON "ErpPurchasingPolicy";
CREATE TRIGGER erp_sales_confirm_rule_lock BEFORE INSERT OR UPDATE ON "ErpPurchasingPolicy"
    FOR EACH ROW EXECUTE FUNCTION erp_sales_confirm_rule_lock();

-- ─── A sales order's life ──────────────────────────────────────────────────
-- As before, with the rule asked at the confirmation, who wrote each revision,
-- and closing as one more end.
CREATE OR REPLACE FUNCTION erp_sales_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    writes text[];
    dispatching "ErpSalesOrderStatus"[] := ARRAY['CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED']::"ErpSalesOrderStatus"[];
    lines_found bigint;
    lines_net bigint;
    second_person boolean;
BEGIN
    -- The key-rotation sweeps re-wrap the closing note: ciphertext in, `v2:`
    -- ciphertext out, every other column unchanged.
    IF TG_OP = 'UPDATE' AND NEW."orderClosingNote" IS DISTINCT FROM OLD."orderClosingNote"
       AND OLD."orderClosingNote" ~ '^v[12]:'
       AND (NEW."orderClosingNote" ~ '^v2:' OR (OLD."orderClosingNote" ~ '^v1:' AND NEW."orderClosingNote" ~ '^v1:'))
       AND (to_jsonb(NEW) - 'orderClosingNote') = (to_jsonb(OLD) - 'orderClosingNote') THEN
        RETURN NEW;
    END IF;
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
           -- A closed order stays closed: what was sent may still come back.
           OR NOT ((OLD."status" = ANY (dispatching) AND NEW."status" = ANY (dispatching))
                   OR (OLD."status" = 'CLOSED' AND NEW."status" = 'CLOSED')) THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_STATE: a dispatch moves only how much of an order went out';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
        -- An edit writes the whole order again as the next revision; the lines
        -- of the earlier one stay, and nothing reads them as the order's.
        writes := ARRAY['customerId', 'warehouseId', 'customerOrderRef', 'outletId', 'outletRef', 'outletShopId', 'orderedDay',
                        'currency', 'revision', 'lineCount', 'netMinor', 'revisedByUserId'];
        IF NEW."revision" <> OLD."revision" + 1 THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_FIXED: an edit writes the next revision';
        END IF;
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'CONFIRMED' THEN
        writes := ARRAY['confirmedByUserId', 'confirmedAt', 'confirmRule'];
        -- The workspace's rule as it stands. The lock is the one a change of
        -- the rule takes alone (`erp_sales_confirm_rule_lock`), so a
        -- confirmation is wholly before that change or wholly after it.
        PERFORM pg_advisory_xact_lock_shared(hashtext('erp-sales-confirm-rule:' || NEW."tenantId"));
        SELECT p."salesOrderSecondPerson" INTO second_person FROM "ErpPurchasingPolicy" p WHERE p."tenantId" = NEW."tenantId";
        IF NEW."confirmRule" IS DISTINCT FROM (CASE WHEN COALESCE(second_person, false) THEN 'SECOND_PERSON' ELSE 'AUTHOR_ALLOWED' END) THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_CONFIRM_RULE: a confirmation records the rule in force';
        END IF;
        IF NEW."confirmRule" = 'SECOND_PERSON'
           AND (NEW."confirmedByUserId" = NEW."createdByUserId" OR NEW."confirmedByUserId" IS NOT DISTINCT FROM NEW."revisedByUserId") THEN
            RAISE EXCEPTION 'ERP_SALES_ORDER_SECOND_PERSON: whoever wrote the order does not confirm it here';
        END IF;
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
    ELSIF OLD."status" IN ('CONFIRMED', 'PARTIALLY_DISPATCHED') AND NEW."status" = 'CLOSED' THEN
        writes := ARRAY['closeCode', 'orderClosingNote', 'closedByUserId', 'closedAt', 'closeCommandId', 'closeCommandHash'];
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

-- As before, and a closed order takes back what it sent.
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
    -- A closed order holds and sends nothing more. What went out may still
    -- come back, and a movement written in error may still be corrected.
    IF o."status" NOT IN ('CONFIRMED', 'PARTIALLY_DISPATCHED', 'DISPATCHED')
       AND NOT (o."status" = 'CLOSED' AND (mv.kind IN ('CUSTOMER_RETURN', 'UNDELIVERED_RETURN')
                                           OR (mv.kind = 'DISPATCH' AND reversed_id IS NOT NULL))) THEN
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

    IF o."status" = 'CLOSED' THEN
        UPDATE "ErpSalesOrder" SET "version" = "version" + 1 WHERE "id" = o."id";
        RETURN NULL;
    END IF;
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
