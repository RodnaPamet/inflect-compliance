-- Inflect Business P25.H, finding 1: a bill matched for goods that have since
-- left the order posted all the same. A match is judged on what the order had
-- received and kept that day; a receipt undone (or goods sent back) between
-- the match and the posting left it saying MATCHED.
--
-- Additive: one read and one trigger. The match's own row is not changed; it
-- is compared again and replaced, which may block it for a second person.

-- The bill's match in force, when one of its lines has less received and kept
-- today than the match was judged on, and bills now ask for more than that.
-- The usecase and the trigger below both read this.
CREATE OR REPLACE FUNCTION erp_bill_match_outdated(p_tenant text, p_bill text) RETURNS text
LANGUAGE sql VOLATILE AS $$
    SELECT m."id"
      FROM "ErpBillMatch" m
      JOIN "ErpBillMatchLine" ml ON ml."tenantId" = m."tenantId" AND ml."matchId" = m."id"
      JOIN "ErpPurchaseOrderLine" ol ON ol."tenantId" = ml."tenantId" AND ol."id" = ml."purchaseOrderLineId"
     WHERE m."tenantId" = p_tenant AND m."billId" = p_bill AND m."live"
       AND ol."receivedQuantity" - ol."returnedQuantity" < ml."receivedQuantity"
       AND ol."receivedQuantity" - ol."returnedQuantity" < (
           SELECT sum(every_line."billedQuantity")
             FROM "ErpBillMatchLine" every_line
             JOIN "ErpBillMatch" every_match ON every_match."tenantId" = every_line."tenantId" AND every_match."id" = every_line."matchId"
            WHERE every_line."tenantId" = p_tenant AND every_line."purchaseOrderLineId" = ol."id" AND every_match."live")
     LIMIT 1;
$$;

-- Asked when the bill's journal is written, and not when the bill is stamped
-- with it: a journal already written is a posting, and must be able to finish.
CREATE OR REPLACE FUNCTION erp_bill_match_outdated_holds_journal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF erp_bill_match_outdated(NEW."tenantId", NEW."sourceId") IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_OUTDATED: goods the bill was compared with are no longer on the order';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_match_outdated_holds_journal ON "ErpSourceEvent";
CREATE TRIGGER erp_bill_match_outdated_holds_journal BEFORE INSERT ON "ErpSourceEvent"
    FOR EACH ROW WHEN (NEW."sourceSystem" = 'ERP_BILLS')
    EXECUTE FUNCTION erp_bill_match_outdated_holds_journal();
