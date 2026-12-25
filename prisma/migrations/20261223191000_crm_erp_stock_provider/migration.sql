-- Inflect Business P25.3c: CRM reads ERP's inventory, read-only.
--
-- ERP names units, warehouses and lots in the workspace's own words: a unit is
-- any text of up to 10 characters (`бр.`), a warehouse code may hold a slash
-- and a lot any text without a space. CRM's rows about a stock provider took
-- only ASCII codes, so a delivery counted in `бр.` could not have been stored.
-- The three codes now take one line of text of the same length as before.
-- Every stored row fits the wider rule. Nothing else changes: the item id, the
-- quantity, the positions and the retirement stamps keep their checks, and a
-- container from before this migration writes nothing the wider rule refuses.

ALTER TABLE "CrmStockItemLink" DROP CONSTRAINT "CrmStockItemLink_shape";
ALTER TABLE "CrmStockItemLink" ADD CONSTRAINT "CrmStockItemLink_shape"
    CHECK (
        "externalItemId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'
        AND "providerUnitCode" ~ '^[^[:cntrl:]]{1,16}$'
        AND "providerUnitCode" = btrim("providerUnitCode")
        AND length(btrim("unitLabel")) BETWEEN 1 AND 20
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("retireReasonCode" IS NULL OR "retireReasonCode" IN ('REPLACED', 'UNLINKED'))
        AND (("state" = 'RETIRED') = ("retiredAt" IS NOT NULL))
        AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
        AND (("retiredAt" IS NULL) = ("retireReasonCode" IS NULL))
        AND (("retiredAt" IS NULL) = ("retiredCommandId" IS NULL))
    );

ALTER TABLE "CrmStockMovementLine" DROP CONSTRAINT "CrmStockMovementLine_shape";
ALTER TABLE "CrmStockMovementLine" ADD CONSTRAINT "CrmStockMovementLine_shape"
    CHECK (
        "position" BETWEEN 1 AND 100
        AND "externalItemId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'
        AND "unitCode" ~ '^[^[:cntrl:]]{1,16}$'
        AND "unitCode" = btrim("unitCode")
        AND "quantity" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "quantity" !~ '^0+(\.0+)?$'
        AND "warehouseCode" ~ '^[^[:cntrl:]]{1,32}$'
        AND "warehouseCode" = btrim("warehouseCode")
        AND ("lotCode" IS NULL OR ("lotCode" ~ '^[^[:cntrl:]]{1,64}$' AND "lotCode" = btrim("lotCode")))
        AND ("orderLinePosition" IS NULL OR "orderLinePosition" BETWEEN 1 AND 100)
    );
