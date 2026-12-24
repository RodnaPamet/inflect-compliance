-- Inflect Business P20.3: a bank match posts its cash beside what it settled.
-- A source event kept by BANK may also keep the receivables and payables it
-- settles; VAT stays allowed beside any subledger but its own. The journal
-- guard (P16.3a) already reads `alsoKeeps` and is unchanged.
ALTER TABLE "ErpSourceEvent" DROP CONSTRAINT "ErpSourceEvent_also_keeps_vat_only";
ALTER TABLE "ErpSourceEvent" ADD CONSTRAINT "ErpSourceEvent_also_keeps"
    CHECK ("alsoKeeps" <@ ARRAY['VAT', 'RECEIVABLE', 'PAYABLE']::"ErpControlKind"[]
       AND NOT ('VAT'::"ErpControlKind" = ANY("alsoKeeps") AND "subledger" IN ('NONE', 'VAT'))
       AND ("subledger" = 'BANK' OR NOT ("alsoKeeps" && ARRAY['RECEIVABLE', 'PAYABLE']::"ErpControlKind"[])));

-- An allocation a bank match made is reversed only as the match is undone or
-- its payment returned.
CREATE OR REPLACE FUNCTION erp_bank_allocation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."allocationSource" = 'BANK' AND NEW."reversedAt" IS NOT NULL AND NEW."reversalCode" IS DISTINCT FROM 'SOURCE_REVERSED' THEN
        RAISE EXCEPTION 'ERP_ALLOCATION_BANK: undone with the bank match that made it';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_allocation_guard ON "ErpAllocation";
CREATE TRIGGER erp_bank_allocation_guard BEFORE UPDATE ON "ErpAllocation"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_allocation_guard();
