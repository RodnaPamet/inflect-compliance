-- Inflect Business P25.1b: purchase orders, drafted, approved by a second person, received by the stock journal.

-- CreateEnum
CREATE TYPE "ErpPurchaseOrderStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ErpPurchaseOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderNumber" INTEGER NOT NULL,
    "supplierId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "expectedDay" DATE NOT NULL,
    "status" "ErpPurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "lineCount" INTEGER NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "approvalTaskId" TEXT,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "decisionCode" TEXT,
    "returnedByUserId" TEXT,
    "returnedAt" TIMESTAMP(3),
    "cancelCode" TEXT,
    "closeCode" TEXT,
    "endedByUserId" TEXT,
    "endedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPurchaseOrderLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "supplierSku" TEXT,
    "unitCode" TEXT NOT NULL,
    "quantityText" TEXT NOT NULL,
    "baseQuantity" DECIMAL(20,6) NOT NULL,
    "unitPrice" TEXT NOT NULL,
    "netMinor" INTEGER NOT NULL,
    "vatRateBp" INTEGER NOT NULL,
    "receivedQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "returnedQuantity" DECIMAL(20,6) NOT NULL DEFAULT 0,

    CONSTRAINT "ErpPurchaseOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpPurchaseOrder_tenantId_status_createdAt_idx" ON "ErpPurchaseOrder"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ErpPurchaseOrder_tenantId_supplierId_createdAt_idx" ON "ErpPurchaseOrder"("tenantId", "supplierId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchaseOrder_tenantId_id_key" ON "ErpPurchaseOrder"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchaseOrder_tenantId_orderNumber_key" ON "ErpPurchaseOrder"("tenantId", "orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchaseOrder_tenantId_commandId_key" ON "ErpPurchaseOrder"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpPurchaseOrderLine_tenantId_itemId_idx" ON "ErpPurchaseOrderLine"("tenantId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchaseOrderLine_tenantId_id_key" ON "ErpPurchaseOrderLine"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchaseOrderLine_tenantId_orderId_revision_lineNo_key" ON "ErpPurchaseOrderLine"("tenantId", "orderId", "revision", "lineNo");

-- AddForeignKey
ALTER TABLE "ErpPurchaseOrder" ADD CONSTRAINT "ErpPurchaseOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPurchaseOrderLine" ADD CONSTRAINT "ErpPurchaseOrderLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPurchaseOrderLine" ADD CONSTRAINT "ErpPurchaseOrderLine_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "ErpPurchaseOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Every column that may be NULL is asked for by name: a CHECK admits NULL.
ALTER TABLE "ErpPurchaseOrder" ADD CONSTRAINT "ErpPurchaseOrder_shape"
    CHECK ("orderNumber" >= 1
       AND "currency" ~ '^[A-Z]{3}$'
       AND "revision" >= 1 AND "version" >= 1
       AND "lineCount" BETWEEN 1 AND 100
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND (("submittedByUserId" IS NULL) = ("submittedAt" IS NULL))
       AND (("approvedByUserId" IS NULL) = ("approvedAt" IS NULL))
       AND (("decisionCode" IS NULL) = ("returnedAt" IS NULL) AND ("decisionCode" IS NULL) = ("returnedByUserId" IS NULL))
       AND (("endedByUserId" IS NULL) = ("endedAt" IS NULL))
       AND ("decisionCode" IS NULL OR "decisionCode" IN ('WRONG_PRICE', 'WRONG_QUANTITY', 'WRONG_SUPPLIER', 'MISSING_DETAIL', 'OTHER'))
       AND ("cancelCode" IS NULL OR "cancelCode" IN ('NOT_NEEDED', 'SUPPLIER_CANNOT_DELIVER', 'DUPLICATE', 'ENTERED_IN_ERROR', 'OTHER'))
       AND ("closeCode" IS NULL OR "closeCode" IN ('SUPPLIER_SHORT', 'NOT_NEEDED', 'OTHER'))
       AND (("status" = 'CANCELLED') = ("cancelCode" IS NOT NULL))
       AND (("status" = 'CLOSED') = ("closeCode" IS NOT NULL))
       AND (("status" IN ('CANCELLED', 'CLOSED')) = ("endedAt" IS NOT NULL))
       AND ("status" <> 'DRAFT' OR ("submittedAt" IS NULL AND "approvedAt" IS NULL))
       AND ("status" <> 'SUBMITTED' OR ("submittedAt" IS NOT NULL AND "approvedAt" IS NULL AND "approvalTaskId" IS NOT NULL))
       AND ("status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED') OR ("submittedAt" IS NOT NULL AND "approvedAt" IS NOT NULL)));

-- The second person: whoever approves neither wrote nor submitted the order.
ALTER TABLE "ErpPurchaseOrder" ADD CONSTRAINT "ErpPurchaseOrder_second_person"
    CHECK ("approvedByUserId" IS NULL
       OR ("approvedByUserId" <> "createdByUserId"
           AND "submittedByUserId" IS NOT NULL AND "approvedByUserId" <> "submittedByUserId"));

ALTER TABLE "ErpPurchaseOrderLine" ADD CONSTRAINT "ErpPurchaseOrderLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 100
       AND "revision" >= 1
       AND char_length("unitCode") BETWEEN 1 AND 20
       AND ("supplierSku" IS NULL OR char_length("supplierSku") BETWEEN 1 AND 64)
       AND "quantityText" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND "unitPrice" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND "baseQuantity" > 0
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "vatRateBp" BETWEEN 0 AND 10000
       AND "receivedQuantity" >= 0
       AND "returnedQuantity" >= 0
       AND "returnedQuantity" <= "receivedQuantity");

-- ─── A purchase order's life ───────────────────────────────────────────────
-- What it orders changes only while it is a draft; what is submitted is what
-- its lines say. The receiving statuses are written by the stock journal
-- alone (`erp_purchase_order_apply_line`, one trigger level down).
CREATE OR REPLACE FUNCTION erp_purchase_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    writes text[];
    receiving "ErpPurchaseOrderStatus"[] := ARRAY['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED']::"ErpPurchaseOrderStatus"[];
    lines_found bigint;
    lines_net bigint;
BEGIN
    IF TG_OP = 'INSERT' OR NEW."supplierId" <> OLD."supplierId" OR NEW."warehouseId" <> OLD."warehouseId" THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpSupplier" s WHERE s."id" = NEW."supplierId" AND s."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: the supplier is not this workspace''s';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpWarehouse" w WHERE w."id" = NEW."warehouseId" AND w."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: the warehouse is not this workspace''s';
        END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."revision" <> 1 OR NEW."decisionCode" IS NOT NULL OR NEW."approvalTaskId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: an order is written as a draft';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: a change moves the version by one';
    END IF;

    IF pg_trigger_depth() > 1 THEN
        -- The stock journal: only how much of the order has arrived.
        IF (to_jsonb(NEW) - 'status' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'version')
           OR NOT ((OLD."status" = ANY (receiving) AND NEW."status" = ANY (receiving)) OR NEW."status" = OLD."status") THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_STATE: a delivery moves only how much has arrived';
        END IF;
        RETURN NEW;
    END IF;

    -- What each step may write beside the status and the version.
    IF OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT' THEN
        writes := ARRAY['supplierId', 'warehouseId', 'currency', 'expectedDay', 'revision', 'lineCount', 'netMinor', 'contentHash'];
        IF NEW."revision" <> OLD."revision" + 1 THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: an edit writes the next revision';
        END IF;
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'SUBMITTED' THEN
        writes := ARRAY['submittedByUserId', 'submittedAt', 'approvalTaskId', 'decisionCode', 'returnedByUserId', 'returnedAt'];
        SELECT count(*), COALESCE(sum(l."netMinor"), 0) INTO lines_found, lines_net
          FROM "ErpPurchaseOrderLine" l
         WHERE l."tenantId" = NEW."tenantId" AND l."orderId" = NEW."id" AND l."revision" = NEW."revision";
        IF lines_found <> NEW."lineCount" OR lines_net <> NEW."netMinor" THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: the order''s lines are not what it says';
        END IF;
    ELSIF OLD."status" = 'SUBMITTED' AND NEW."status" = 'APPROVED' THEN
        writes := ARRAY['approvedByUserId', 'approvedAt'];
    ELSIF OLD."status" = 'SUBMITTED' AND NEW."status" = 'DRAFT' THEN
        writes := ARRAY['submittedByUserId', 'submittedAt', 'decisionCode', 'returnedByUserId', 'returnedAt'];
        IF NEW."decisionCode" IS NULL THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_STATE: a return gives its reason';
        END IF;
    ELSIF OLD."status" IN ('DRAFT', 'SUBMITTED', 'APPROVED') AND NEW."status" = 'CANCELLED' THEN
        writes := ARRAY['cancelCode', 'endedByUserId', 'endedAt'];
        IF EXISTS (SELECT 1 FROM "ErpPurchaseOrderLine" l
                    WHERE l."tenantId" = NEW."tenantId" AND l."orderId" = NEW."id" AND l."receivedQuantity" > 0) THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_RECEIVED: something was received on this order';
        END IF;
    ELSIF OLD."status" IN ('APPROVED', 'PARTIALLY_RECEIVED') AND NEW."status" = 'CLOSED' THEN
        writes := ARRAY['closeCode', 'endedByUserId', 'endedAt'];
    ELSE
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_STATE: an order that is % does not become %', OLD."status", NEW."status";
    END IF;
    IF (to_jsonb(NEW) - writes - 'status' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - writes - 'status' - 'version') THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: what an order says changes only while it is a draft';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchase_order_guard ON "ErpPurchaseOrder";
CREATE TRIGGER erp_purchase_order_guard BEFORE INSERT OR UPDATE ON "ErpPurchaseOrder"
    FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_guard();

-- A line is written once, with its draft's current revision; afterwards only
-- its received and returned quantities move, and only from the stock journal.
CREATE OR REPLACE FUNCTION erp_purchase_order_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."receivedQuantity" <> 0 OR NEW."returnedQuantity" <> 0 THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_LINE_FIXED: nothing has arrived on a new line';
        END IF;
        -- Held until the line is committed, so a submission running beside it
        -- waits and counts it.
        PERFORM 1 FROM "ErpPurchaseOrder" o
          WHERE o."id" = NEW."orderId" AND o."tenantId" = NEW."tenantId"
            AND o."status" = 'DRAFT' AND o."revision" = NEW."revision" FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_LINE_FIXED: lines are written with a draft''s current revision';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i WHERE i."id" = NEW."itemId" AND i."tenantId" = NEW."tenantId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_LINE_FIXED: the item is not goods of this workspace';
        END IF;
        RETURN NEW;
    END IF;
    IF pg_trigger_depth() < 2
       OR (to_jsonb(NEW) - 'receivedQuantity' - 'returnedQuantity') IS DISTINCT FROM (to_jsonb(OLD) - 'receivedQuantity' - 'returnedQuantity') THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_LINE_FIXED: a line is written once; the stock journal keeps what arrived';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchase_order_line_guard ON "ErpPurchaseOrderLine";
CREATE TRIGGER erp_purchase_order_line_guard BEFORE INSERT OR UPDATE ON "ErpPurchaseOrderLine"
    FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_line_guard();

-- ─── What the stock journal does to an order (P25.2a) ──────────────────────
-- Fired AFTER INSERT on each "ErpStockMovementLine". A RECEIPT or a
-- SUPPLIER_RETURN of a PURCHASE_ORDER movement, or the CORRECTION that
-- reverses one, moves its order line by the line's own on-hand change: goods
-- in raise `receivedQuantity`, goods sent back raise `returnedQuantity`, and
-- a reversal takes either back. The order's status follows what was kept
-- (received less returned). Any other movement is not this function's.
CREATE OR REPLACE FUNCTION erp_purchase_order_apply_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    effect text;
    order_id text;
    o record;
    l record;
    tolerance_bp integer;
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
    END IF;
    IF mv.source_kind IS DISTINCT FROM 'PURCHASE_ORDER' OR mv.kind NOT IN ('RECEIPT', 'SUPPLIER_RETURN') THEN
        RETURN NULL;
    END IF;
    effect := mv.kind;
    order_id := mv.source_id;

    SELECT po."id", po."status", po."revision", po."warehouseId" INTO o
      FROM "ErpPurchaseOrder" po WHERE po."id" = order_id AND po."tenantId" = NEW."tenantId" FOR UPDATE;
    SELECT pl."id", pl."itemId", pl."baseQuantity", pl."receivedQuantity", pl."returnedQuantity" INTO l
      FROM "ErpPurchaseOrderLine" pl
     WHERE pl."id" = NEW."sourceLineId" AND pl."tenantId" = NEW."tenantId" AND pl."orderId" = order_id AND pl."revision" = o."revision"
       FOR UPDATE;
    IF o."id" IS NULL OR l."id" IS NULL OR l."itemId" <> NEW."itemId" THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_SOURCE: the movement line names no line of its order for that item';
    END IF;

    IF NEW."kind"::text = 'RECEIPT' THEN
        IF o."status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED') THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_NOT_OPEN: nothing is received on an order that is %', o."status";
        END IF;
        IF o."warehouseId" <> NEW."warehouseId" THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_SOURCE: the order is delivered to another warehouse';
        END IF;
        SELECT p."quantityToleranceBp" INTO tolerance_bp FROM "ErpPurchasingPolicy" p WHERE p."tenantId" = NEW."tenantId";
        IF (l."receivedQuantity" + NEW."onHandDelta" - l."returnedQuantity") * 10000 > l."baseQuantity" * (10000 + COALESCE(tolerance_bp, 0)) THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_OVER_RECEIPT: more would be received than was ordered';
        END IF;
    END IF;

    IF effect = 'RECEIPT' THEN
        IF l."receivedQuantity" + NEW."onHandDelta" < l."returnedQuantity" THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_RETURNED: what was sent back to the supplier was received on this line';
        END IF;
        UPDATE "ErpPurchaseOrderLine" SET "receivedQuantity" = "receivedQuantity" + NEW."onHandDelta" WHERE "id" = l."id";
    ELSE
        IF l."returnedQuantity" - NEW."onHandDelta" > l."receivedQuantity" THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_OVER_RETURN: more would be sent back than was received';
        END IF;
        UPDATE "ErpPurchaseOrderLine" SET "returnedQuantity" = "returnedQuantity" - NEW."onHandDelta" WHERE "id" = l."id";
    END IF;

    next_status := o."status";
    IF o."status" IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED') THEN
        SELECT CASE
                 WHEN bool_and(pl."receivedQuantity" - pl."returnedQuantity" >= pl."baseQuantity") THEN 'RECEIVED'
                 WHEN bool_or(pl."receivedQuantity" > 0) THEN 'PARTIALLY_RECEIVED'
                 ELSE 'APPROVED'
               END::"ErpPurchaseOrderStatus"
          INTO next_status
          FROM "ErpPurchaseOrderLine" pl
         WHERE pl."tenantId" = NEW."tenantId" AND pl."orderId" = order_id AND pl."revision" = o."revision";
    END IF;
    UPDATE "ErpPurchaseOrder" SET "status" = next_status, "version" = "version" + 1 WHERE "id" = order_id;
    RETURN NULL;
END;
$$;

-- The stock journal comes later (20261223182000). Where it already exists the
-- trigger is attached here; otherwise a later migration attaches it:
--   CREATE TRIGGER erp_purchase_order_apply_line AFTER INSERT ON "ErpStockMovementLine"
--       FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_apply_line();
DO $$
BEGIN
    IF to_regclass('public."ErpStockMovementLine"') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS erp_purchase_order_apply_line ON "ErpStockMovementLine";
        CREATE TRIGGER erp_purchase_order_apply_line AFTER INSERT ON "ErpStockMovementLine"
            FOR EACH ROW EXECUTE FUNCTION erp_purchase_order_apply_line();
    END IF;
END
$$;

-- Statutory records: the application deletes none. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpPurchaseOrder", "ErpPurchaseOrderLine" TO app_user;
        REVOKE DELETE ON "ErpPurchaseOrder", "ErpPurchaseOrderLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpPurchaseOrder', 'ErpPurchaseOrderLine']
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
