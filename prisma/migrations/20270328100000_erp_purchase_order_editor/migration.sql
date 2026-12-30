-- A purchase order names who wrote its current revision, as a sales order does,
-- and that person does not approve it.
--
-- An edit writes the order's whole content again, so whoever made it stands
-- behind every line. NULL while the order is as its author wrote it.

-- AlterTable
ALTER TABLE "ErpPurchaseOrder" ADD COLUMN     "revisedByUserId" TEXT;

-- Orders edited before this and not approved yet: the trail says who made the
-- latest edit. One it does not name stays NULL and is edited again before it
-- is approved. The guard admits only an order's own steps, so it is off for
-- this one statement; the block is one transaction.
DO $$
BEGIN
    ALTER TABLE "ErpPurchaseOrder" DISABLE TRIGGER erp_purchase_order_guard;
    UPDATE "ErpPurchaseOrder" o
       SET "revisedByUserId" = (
           SELECT a."userId" FROM "AuditLog" a
            WHERE a."tenantId" = o."tenantId" AND a."entityId" = o."id"
              AND a."action" = 'ERP_PURCHASE_ORDER_EDITED'
            ORDER BY a."createdAt" DESC, a."id" DESC LIMIT 1)
     WHERE o."revision" > 1 AND o."approvedByUserId" IS NULL;
    ALTER TABLE "ErpPurchaseOrder" ENABLE TRIGGER erp_purchase_order_guard;
END;
$$;

-- Every column that may be NULL is asked for by name: a CHECK admits NULL. An
-- order approved before this keeps NULL.
ALTER TABLE "ErpPurchaseOrder" ADD CONSTRAINT "ErpPurchaseOrder_editor_not_approver"
    CHECK ("approvedByUserId" IS NULL OR "revisedByUserId" IS NULL OR "approvedByUserId" <> "revisedByUserId");
ALTER TABLE "ErpPurchaseOrder" ADD CONSTRAINT "ErpPurchaseOrder_editor_shape"
    CHECK ("revision" > 1 OR "revisedByUserId" IS NULL);

-- As before, with the editor written by an edit alone and named before approval.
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
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."revision" <> 1 OR NEW."revisedByUserId" IS NOT NULL OR NEW."decisionCode" IS NOT NULL OR NEW."approvalTaskId" IS NOT NULL THEN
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
        writes := ARRAY['supplierId', 'warehouseId', 'currency', 'expectedDay', 'revision', 'revisedByUserId', 'lineCount', 'netMinor', 'contentHash'];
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
        IF NEW."revision" > 1 AND NEW."revisedByUserId" IS NULL THEN
            RAISE EXCEPTION 'ERP_PURCHASE_ORDER_FIXED: an edited order says who edited it before it is approved';
        END IF;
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
