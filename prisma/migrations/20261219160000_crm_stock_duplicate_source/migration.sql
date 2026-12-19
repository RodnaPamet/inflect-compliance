-- Inflect Business P10.H: a movement its order already counted under the
-- same kind and source id, read again through another stock connection (the
-- read adapter switched with events pending), is refused DUPLICATE_SOURCE_ID.
-- The CHECK's closed list of refusal reasons gains that one reason; nothing
-- else in it changes, and no stored row holds a reason outside the old list.
ALTER TABLE "CrmStockMovement" DROP CONSTRAINT "CrmStockMovement_shape";

ALTER TABLE "CrmStockMovement" ADD CONSTRAINT "CrmStockMovement_shape"
    CHECK (
        "sourceId" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
        AND "sourceHash" ~ '^[0-9a-f]{64}$'
        AND "orderReference" ~ '^[^[:cntrl:]]{1,100}$'
        AND ("deliveryReference" IS NULL OR "deliveryReference" ~ '^[^[:cntrl:]]{1,100}$')
        AND (("state" = 'REJECTED') = ("reasonCode" IS NOT NULL))
        AND ("reasonCode" IS NULL OR "reasonCode" IN (
            'UNREADABLE', 'UNKNOWN_ORDER', 'ORDER_NOT_CONFIRMED', 'ORDER_CANCELLED', 'UNKNOWN_ITEM',
            'UNIT_MISMATCH', 'ITEM_NOT_ON_ORDER', 'AMBIGUOUS_LINE', 'OVER_DELIVERY', 'OVER_RETURN',
            'DUPLICATE_DELIVERY_REFERENCE', 'DUPLICATE_SOURCE_ID'))
        AND ("state" <> 'APPLIED' OR ("kind" IS NOT NULL AND "orderId" IS NOT NULL))
        AND ("kind" IS NOT NULL OR "reasonCode" = 'UNREADABLE')
    );
