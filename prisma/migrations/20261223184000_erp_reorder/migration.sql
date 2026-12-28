-- Inflect Business P25.1c: when an item runs low in a warehouse, and the suggestions a buyer decides.

-- CreateEnum
CREATE TYPE "ErpReorderProposalStatus" AS ENUM ('OPEN', 'ORDERED', 'DISMISSED');

-- CreateTable
CREATE TABLE "ErpReorderRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "reorderPoint" DECIMAL(20,6) NOT NULL,
    "reorderQuantity" DECIMAL(20,6) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpReorderRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpReorderProposal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "proposalNumber" INTEGER NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "reorderPoint" DECIMAL(20,6) NOT NULL,
    "reorderQuantity" DECIMAL(20,6) NOT NULL,
    "availableQuantity" DECIMAL(20,6) NOT NULL,
    "inboundQuantity" DECIMAL(20,6) NOT NULL,
    "figuresAt" TIMESTAMP(3) NOT NULL,
    "suggestedQuantity" DECIMAL(20,6) NOT NULL,
    "orderUnitId" TEXT NOT NULL,
    "orderUnitCode" TEXT NOT NULL,
    "orderQuantityText" TEXT NOT NULL,
    "status" "ErpReorderProposalStatus" NOT NULL DEFAULT 'OPEN',
    "taskId" TEXT NOT NULL,
    "purchaseOrderId" TEXT,
    "dismissCode" TEXT,
    "requestedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpReorderProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpReorderRule_tenantId_itemId_idx" ON "ErpReorderRule"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpReorderRule_tenantId_supplierId_idx" ON "ErpReorderRule"("tenantId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReorderRule_tenantId_id_key" ON "ErpReorderRule"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReorderRule_tenantId_warehouseId_itemId_key" ON "ErpReorderRule"("tenantId", "warehouseId", "itemId");

-- CreateIndex
CREATE INDEX "ErpReorderProposal_tenantId_status_proposalNumber_idx" ON "ErpReorderProposal"("tenantId", "status", "proposalNumber");

-- CreateIndex
CREATE INDEX "ErpReorderProposal_tenantId_warehouseId_itemId_idx" ON "ErpReorderProposal"("tenantId", "warehouseId", "itemId");

-- CreateIndex
CREATE INDEX "ErpReorderProposal_tenantId_itemId_idx" ON "ErpReorderProposal"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpReorderProposal_tenantId_supplierId_idx" ON "ErpReorderProposal"("tenantId", "supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReorderProposal_tenantId_id_key" ON "ErpReorderProposal"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReorderProposal_tenantId_proposalNumber_key" ON "ErpReorderProposal"("tenantId", "proposalNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReorderProposal_tenantId_purchaseOrderId_key" ON "ErpReorderProposal"("tenantId", "purchaseOrderId");

-- AddForeignKey
ALTER TABLE "ErpReorderRule" ADD CONSTRAINT "ErpReorderRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderRule" ADD CONSTRAINT "ErpReorderRule_tenantId_warehouseId_fkey" FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "ErpWarehouse"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderRule" ADD CONSTRAINT "ErpReorderRule_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderRule" ADD CONSTRAINT "ErpReorderRule_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId", "supplierId") REFERENCES "ErpSupplier"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderProposal" ADD CONSTRAINT "ErpReorderProposal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderProposal" ADD CONSTRAINT "ErpReorderProposal_tenantId_warehouseId_fkey" FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "ErpWarehouse"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderProposal" ADD CONSTRAINT "ErpReorderProposal_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReorderProposal" ADD CONSTRAINT "ErpReorderProposal_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId", "supplierId") REFERENCES "ErpSupplier"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- One open proposal per warehouse and item, whoever asks and however often.
CREATE UNIQUE INDEX "ErpReorderProposal_one_open_key" ON "ErpReorderProposal"("tenantId", "warehouseId", "itemId") WHERE "status" = 'OPEN';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpReorderRule" ADD CONSTRAINT "ErpReorderRule_shape"
    CHECK ("reorderPoint" >= 0 AND "reorderQuantity" > 0 AND "version" >= 1);

-- A proposal says why it was made: what was free and on its way was at or
-- below the reorder point, and it suggests at least the rule's quantity.
ALTER TABLE "ErpReorderProposal" ADD CONSTRAINT "ErpReorderProposal_shape"
    CHECK ("proposalNumber" >= 1 AND "version" >= 1
       AND "reorderPoint" >= 0 AND "reorderQuantity" > 0
       AND "availableQuantity" >= 0 AND "inboundQuantity" >= 0
       AND "availableQuantity" + "inboundQuantity" <= "reorderPoint"
       AND "suggestedQuantity" >= "reorderQuantity"
       AND char_length("orderUnitCode") BETWEEN 1 AND 20
       AND "orderQuantityText" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND (("status" = 'OPEN') = ("decidedAt" IS NULL))
       AND (("decidedByUserId" IS NULL) = ("decidedAt" IS NULL))
       AND (("status" = 'ORDERED') = ("purchaseOrderId" IS NOT NULL))
       AND (("status" = 'DISMISSED') = ("dismissCode" IS NOT NULL))
       AND ("dismissCode" IS NULL OR "dismissCode" IN ('NOT_NEEDED', 'ORDERED_ELSEWHERE', 'ITEM_DISCONTINUED', 'RULE_WRONG', 'OTHER')));

-- ─── A rule keeps its warehouse and item ───────────────────────────────────
CREATE OR REPLACE FUNCTION erp_reorder_rule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_REORDER_RULE_FIXED: a rule starts at version one';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i WHERE i."id" = NEW."itemId" AND i."tenantId" = NEW."tenantId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_ITEM_NOT_GOODS: only goods are kept in stock';
        END IF;
    ELSIF (NEW."id", NEW."tenantId", NEW."warehouseId", NEW."itemId", NEW."createdByUserId", NEW."createdAt")
          IS DISTINCT FROM (OLD."id", OLD."tenantId", OLD."warehouseId", OLD."itemId", OLD."createdByUserId", OLD."createdAt")
          OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_REORDER_RULE_FIXED: a rule keeps its warehouse and item and moves its version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_reorder_rule_guard ON "ErpReorderRule";
CREATE TRIGGER erp_reorder_rule_guard BEFORE INSERT OR UPDATE ON "ErpReorderRule"
    FOR EACH ROW EXECUTE FUNCTION erp_reorder_rule_guard();

-- ─── A proposal is decided once ────────────────────────────────────────────
-- It is written only where ERP keeps the stock and the warehouse is in use, so
-- a stale or another system's figure never suggests a purchase. What it says
-- never changes. An ORDERED one names the order drafted from it: the command
-- that wrote that order names this proposal, for its supplier, warehouse and
-- item.
CREATE OR REPLACE FUNCTION erp_reorder_proposal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    warehouse_status text;
BEGIN
    IF TG_OP = 'INSERT' AND (NEW."status" <> 'OPEN' OR NEW."version" <> 1) THEN
        RAISE EXCEPTION 'ERP_REORDER_PROPOSAL_FIXED: a proposal is written open';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD."status" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_REORDER_PROPOSAL_FIXED: a proposal is decided once';
        END IF;
        IF NEW."status" = 'OPEN' OR NEW."version" <> OLD."version" + 1
           OR (to_jsonb(NEW) - ARRAY['status', 'version', 'purchaseOrderId', 'dismissCode', 'decidedByUserId', 'decidedAt'])
              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'version', 'purchaseOrderId', 'dismissCode', 'decidedByUserId', 'decidedAt']) THEN
            RAISE EXCEPTION 'ERP_REORDER_PROPOSAL_FIXED: what a proposal says never changes';
        END IF;
    END IF;
    IF NEW."status" = 'DISMISSED' THEN
        RETURN NEW;
    END IF;

    SELECT w."status"::text INTO warehouse_status FROM "ErpWarehouse" w
     WHERE w."id" = NEW."warehouseId" AND w."tenantId" = NEW."tenantId" FOR SHARE;
    IF warehouse_status = 'FROZEN' THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FROZEN: the warehouse is frozen';
    ELSIF warehouse_status IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_ARCHIVED: the warehouse is archived';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpStockAuthority" a
                    WHERE a."tenantId" = NEW."tenantId" AND a."warehouseId" = NEW."warehouseId"
                      AND a."validTo" IS NULL AND a."writer" = 'ERP') THEN
        RAISE EXCEPTION 'ERP_STOCK_WRITER_EXTERNAL: another system writes this warehouse''s stock';
    END IF;
    IF NEW."status" = 'ORDERED' AND NOT EXISTS (
        SELECT 1 FROM "ErpPurchaseOrder" o
          JOIN "ErpPurchaseOrderLine" l ON l."tenantId" = o."tenantId" AND l."orderId" = o."id" AND l."revision" = o."revision"
         WHERE o."tenantId" = NEW."tenantId" AND o."id" = NEW."purchaseOrderId" AND o."status" = 'DRAFT'
           AND o."commandId" = '#reorder-proposal:' || NEW."id"
           AND o."supplierId" = NEW."supplierId" AND o."warehouseId" = NEW."warehouseId"
           AND l."itemId" = NEW."itemId" AND l."baseQuantity" = NEW."suggestedQuantity") THEN
        RAISE EXCEPTION 'ERP_REORDER_PROPOSAL_ORDER: the order named is not the one drafted from this proposal';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_reorder_proposal_guard ON "ErpReorderProposal";
CREATE TRIGGER erp_reorder_proposal_guard BEFORE INSERT OR UPDATE ON "ErpReorderProposal"
    FOR EACH ROW EXECUTE FUNCTION erp_reorder_proposal_guard();

-- A rule is taken out of use and a proposal is dismissed; neither is deleted.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpReorderRule", "ErpReorderProposal" TO app_user;
        REVOKE DELETE ON "ErpReorderRule", "ErpReorderProposal" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpReorderRule', 'ErpReorderProposal']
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
