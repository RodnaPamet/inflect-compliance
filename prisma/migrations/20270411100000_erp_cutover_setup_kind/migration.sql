-- The shorter set-up of a company that brings no records over and uploads
-- its own files (P28). Every cutover already planned is a FULL one, and
-- so is every one an earlier build plans. The kind is fixed when it is planned.
SET lock_timeout = '5s';

ALTER TABLE "ErpCutover" ADD COLUMN "setupKind" TEXT NOT NULL DEFAULT 'FULL';
ALTER TABLE "ErpCutover" ADD CONSTRAINT "ErpCutover_setup_kind" CHECK (
    "setupKind" = 'FULL' OR ("setupKind" = 'BY_HAND' AND "formerSystemLabel" IS NULL AND NOT "withCrm"));

DROP TRIGGER erp_cutover_steps ON "ErpCutover";
CREATE TRIGGER erp_cutover_steps BEFORE INSERT OR UPDATE ON "ErpCutover" FOR EACH ROW EXECUTE FUNCTION erp_cutover_steps('cutoverStatus', 'PLANNED', 'PLANNED>FROZEN,PLANNED>ABANDONED,FROZEN>PLANNED,FROZEN>ACTIVE,FROZEN>ABANDONED,ACTIVE>CLOSED,ACTIVE>RETURNED', 'tenantId,bookId,cutoverNo,cutoverDay,formerSystemLabel,withCrm,setupKind,createKey,createFingerprint,createdByUserId,createdAt', '');

-- The shorter checklist asks nothing about paying, payroll or goods, so none of
-- them changes over under it.
CREATE OR REPLACE FUNCTION erp_cutover_by_hand_areas() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."domain" NOT IN ('SALES', 'FILINGS')
       AND EXISTS (SELECT 1 FROM "ErpCutover" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."cutoverId" AND "setupKind" = 'BY_HAND') THEN
        RAISE EXCEPTION 'ERP_CUTOVER_BY_HAND_AREAS: the shorter set-up covers sales and tax filings';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cutover_by_hand_areas BEFORE INSERT ON "ErpCutoverDomain" FOR EACH ROW EXECUTE FUNCTION erp_cutover_by_hand_areas();

RESET lock_timeout;
