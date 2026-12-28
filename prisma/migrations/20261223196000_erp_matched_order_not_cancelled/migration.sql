-- Inflect Business P25.H, second reading: a purchase order was cancelled while
-- a supplier's bill was matched to it (its receipt had been undone). A
-- cancelled order takes no match, so the bill could never be compared again
-- and stayed out of the ledger for good. Such an order is closed instead,
-- which ends it as well and still takes a match a second person can accept.
--
-- Additive: one function and one trigger. A match takes the order's row lock,
-- so this reads the matches as they stand once the order is held.
CREATE OR REPLACE FUNCTION erp_purchase_order_matched_not_cancelled() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpBillMatch" m WHERE m."tenantId" = NEW."tenantId" AND m."purchaseOrderId" = NEW."id" AND m."live") THEN
        RAISE EXCEPTION 'ERP_PURCHASE_ORDER_MATCHED: a bill is matched to this order, so it is closed and not cancelled';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchase_order_matched_not_cancelled ON "ErpPurchaseOrder";
CREATE TRIGGER erp_purchase_order_matched_not_cancelled BEFORE UPDATE ON "ErpPurchaseOrder"
    FOR EACH ROW WHEN (NEW."status" = 'CANCELLED' AND OLD."status" IS DISTINCT FROM NEW."status")
    EXECUTE FUNCTION erp_purchase_order_matched_not_cancelled();
