-- Inflect Business P25.2a: the ERP stock journal.
--
-- Every movement of stock is a numbered row with its lines, written once. The
-- line trigger moves the balance, the reservation, the serial and the cost
-- event; nothing else may write one. An opening and a correction post only
-- what a second person approved. Two unique indexes are partial, and the
-- guards below are triggers, so the schema file cannot spell them.

-- CreateEnum
CREATE TYPE "ErpStockMovementKind" AS ENUM ('OPENING', 'RECEIPT', 'RESERVATION', 'RELEASE', 'DISPATCH', 'CUSTOMER_RETURN', 'UNDELIVERED_RETURN', 'SUPPLIER_RETURN', 'TRANSFER_OUT', 'TRANSFER_IN', 'RELOCATION', 'CORRECTION');

-- CreateEnum
CREATE TYPE "ErpStockSourceKind" AS ENUM ('ACTIVATION', 'PURCHASE_ORDER', 'SALES_ORDER', 'TRANSFER', 'CORRECTION', 'DIRECT');

-- CreateEnum
CREATE TYPE "ErpStockDecisionStatus" AS ENUM ('PREPARED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ErpStockCorrectionReason" AS ENUM ('COUNT_DIFFERENCE', 'DAMAGE', 'EXPIRED', 'FOUND', 'ENTRY_ERROR', 'REVERSAL');

-- CreateEnum
CREATE TYPE "ErpCostEventState" AS ENUM ('PENDING');

-- CreateTable
CREATE TABLE "ErpStockLot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "lotCode" TEXT NOT NULL,
    "expiryDay" DATE,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockSerial" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "serialCode" TEXT NOT NULL,
    "receivedLineId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockSerial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementNumber" INTEGER NOT NULL,
    "kind" "ErpStockMovementKind" NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "sourceKind" "ErpStockSourceKind" NOT NULL,
    "sourceId" TEXT,
    "orderReference" TEXT,
    "documentRef" TEXT,
    "reversesMovementId" TEXT,
    "lineCount" INTEGER NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "approvedByUserId" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockMovementLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "kind" "ErpStockMovementKind" NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "binId" TEXT NOT NULL,
    "binCode" TEXT NOT NULL,
    "lotId" TEXT,
    "lotCode" TEXT,
    "serialId" TEXT,
    "serialCode" TEXT,
    "balanceKey" TEXT NOT NULL,
    "onHandDelta" DECIMAL(20,6) NOT NULL,
    "reservedDelta" DECIMAL(20,6) NOT NULL,
    "quantityText" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "reservationId" TEXT,
    "sourceLineId" TEXT,
    "reversesLineId" TEXT,

    CONSTRAINT "ErpStockMovementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockBalance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "balanceKey" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "binId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "lotId" TEXT,
    "serialId" TEXT,
    "onHand" DECIMAL(20,6) NOT NULL,
    "reserved" DECIMAL(20,6) NOT NULL,
    "lastMovementAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockReservation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sourceKind" "ErpStockSourceKind" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceLineId" TEXT,
    "movementLineId" TEXT NOT NULL,
    "orderReference" TEXT,
    "balanceKey" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "binId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "lotId" TEXT,
    "serialId" TEXT,
    "quantity" DECIMAL(20,6) NOT NULL,
    "consumed" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "released" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockActivation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "cutoverAt" TIMESTAMP(3) NOT NULL,
    "linesJson" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "emptyOpening" BOOLEAN NOT NULL DEFAULT false,
    "externalOutstandingRef" TEXT,
    "outstandingAcknowledged" BOOLEAN NOT NULL DEFAULT false,
    "status" "ErpStockDecisionStatus" NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "movementId" TEXT,
    "reservationMovementId" TEXT,
    "writeOutMovementId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpStockActivation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockCorrection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "correctionNumber" INTEGER NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "reasonCode" "ErpStockCorrectionReason" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "linesJson" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "reversesMovementId" TEXT,
    "supportRef" TEXT,
    "status" "ErpStockDecisionStatus" NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "movementId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpStockCorrection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCostEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementLineId" TEXT NOT NULL,
    "kind" "ErpStockMovementKind" NOT NULL,
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "state" "ErpCostEventState" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockLot_tenantId_id_key" ON "ErpStockLot"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockLot_tenantId_itemId_lotCode_key" ON "ErpStockLot"("tenantId", "itemId", "lotCode");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockSerial_tenantId_id_key" ON "ErpStockSerial"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockSerial_tenantId_itemId_serialCode_key" ON "ErpStockSerial"("tenantId", "itemId", "serialCode");

-- CreateIndex
CREATE INDEX "ErpStockMovement_tenantId_warehouseId_movementNumber_idx" ON "ErpStockMovement"("tenantId", "warehouseId", "movementNumber");

-- CreateIndex
CREATE INDEX "ErpStockMovement_tenantId_sourceKind_sourceId_idx" ON "ErpStockMovement"("tenantId", "sourceKind", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovement_tenantId_id_key" ON "ErpStockMovement"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovement_tenantId_movementNumber_key" ON "ErpStockMovement"("tenantId", "movementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovement_tenantId_commandId_key" ON "ErpStockMovement"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovement_tenantId_reversesMovementId_key" ON "ErpStockMovement"("tenantId", "reversesMovementId");

-- CreateIndex
CREATE INDEX "ErpStockMovementLine_tenantId_balanceKey_idx" ON "ErpStockMovementLine"("tenantId", "balanceKey");

-- CreateIndex
CREATE INDEX "ErpStockMovementLine_tenantId_itemId_warehouseId_idx" ON "ErpStockMovementLine"("tenantId", "itemId", "warehouseId");

-- CreateIndex
CREATE INDEX "ErpStockMovementLine_tenantId_sourceLineId_idx" ON "ErpStockMovementLine"("tenantId", "sourceLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovementLine_tenantId_id_key" ON "ErpStockMovementLine"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovementLine_tenantId_movementId_lineNo_key" ON "ErpStockMovementLine"("tenantId", "movementId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockMovementLine_tenantId_reversesLineId_key" ON "ErpStockMovementLine"("tenantId", "reversesLineId");

-- CreateIndex
CREATE INDEX "ErpStockBalance_tenantId_warehouseId_itemId_idx" ON "ErpStockBalance"("tenantId", "warehouseId", "itemId");

-- CreateIndex
CREATE INDEX "ErpStockBalance_tenantId_itemId_idx" ON "ErpStockBalance"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpStockBalance_tenantId_binId_idx" ON "ErpStockBalance"("tenantId", "binId");

-- CreateIndex
CREATE INDEX "ErpStockBalance_tenantId_lotId_idx" ON "ErpStockBalance"("tenantId", "lotId");

-- CreateIndex
CREATE INDEX "ErpStockBalance_tenantId_serialId_idx" ON "ErpStockBalance"("tenantId", "serialId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockBalance_tenantId_id_key" ON "ErpStockBalance"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockBalance_tenantId_balanceKey_key" ON "ErpStockBalance"("tenantId", "balanceKey");

-- CreateIndex
CREATE INDEX "ErpStockReservation_tenantId_warehouseId_itemId_createdAt_idx" ON "ErpStockReservation"("tenantId", "warehouseId", "itemId", "createdAt");

-- CreateIndex
CREATE INDEX "ErpStockReservation_tenantId_balanceKey_idx" ON "ErpStockReservation"("tenantId", "balanceKey");

-- CreateIndex
CREATE INDEX "ErpStockReservation_tenantId_sourceKind_sourceId_idx" ON "ErpStockReservation"("tenantId", "sourceKind", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockReservation_tenantId_id_key" ON "ErpStockReservation"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockReservation_tenantId_movementLineId_key" ON "ErpStockReservation"("tenantId", "movementLineId");

-- CreateIndex
CREATE INDEX "ErpStockActivation_tenantId_warehouseId_preparedAt_idx" ON "ErpStockActivation"("tenantId", "warehouseId", "preparedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockActivation_tenantId_id_key" ON "ErpStockActivation"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockActivation_tenantId_commandId_key" ON "ErpStockActivation"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpStockCorrection_tenantId_warehouseId_status_correctionNu_idx" ON "ErpStockCorrection"("tenantId", "warehouseId", "status", "correctionNumber");

-- CreateIndex
CREATE INDEX "ErpStockCorrection_tenantId_reversesMovementId_idx" ON "ErpStockCorrection"("tenantId", "reversesMovementId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockCorrection_tenantId_id_key" ON "ErpStockCorrection"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockCorrection_tenantId_correctionNumber_key" ON "ErpStockCorrection"("tenantId", "correctionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockCorrection_tenantId_commandId_key" ON "ErpStockCorrection"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpCostEvent_tenantId_state_createdAt_idx" ON "ErpCostEvent"("tenantId", "state", "createdAt");

-- CreateIndex
CREATE INDEX "ErpCostEvent_tenantId_itemId_warehouseId_idx" ON "ErpCostEvent"("tenantId", "itemId", "warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCostEvent_tenantId_id_key" ON "ErpCostEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCostEvent_tenantId_movementLineId_key" ON "ErpCostEvent"("tenantId", "movementLineId");

-- AddForeignKey
ALTER TABLE "ErpStockLot" ADD CONSTRAINT "ErpStockLot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockLot" ADD CONSTRAINT "ErpStockLot_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockSerial" ADD CONSTRAINT "ErpStockSerial_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockSerial" ADD CONSTRAINT "ErpStockSerial_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockMovement" ADD CONSTRAINT "ErpStockMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockMovement" ADD CONSTRAINT "ErpStockMovement_tenantId_reversesMovementId_fkey" FOREIGN KEY ("tenantId", "reversesMovementId") REFERENCES "ErpStockMovement"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockMovementLine" ADD CONSTRAINT "ErpStockMovementLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockMovementLine" ADD CONSTRAINT "ErpStockMovementLine_tenantId_movementId_fkey" FOREIGN KEY ("tenantId", "movementId") REFERENCES "ErpStockMovement"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_tenantId_binId_fkey" FOREIGN KEY ("tenantId", "binId") REFERENCES "ErpBin"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_tenantId_lotId_fkey" FOREIGN KEY ("tenantId", "lotId") REFERENCES "ErpStockLot"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_tenantId_serialId_fkey" FOREIGN KEY ("tenantId", "serialId") REFERENCES "ErpStockSerial"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockReservation" ADD CONSTRAINT "ErpStockReservation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockActivation" ADD CONSTRAINT "ErpStockActivation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockCorrection" ADD CONSTRAINT "ErpStockCorrection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCostEvent" ADD CONSTRAINT "ErpCostEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCostEvent" ADD CONSTRAINT "ErpCostEvent_tenantId_movementLineId_fkey" FOREIGN KEY ("tenantId", "movementLineId") REFERENCES "ErpStockMovementLine"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- A serial stands in one place, and an activation waits once per warehouse.
CREATE UNIQUE INDEX "ErpStockBalance_one_place_per_serial" ON "ErpStockBalance"("tenantId", "serialId") WHERE "onHand" > 0;
CREATE UNIQUE INDEX "ErpStockActivation_one_prepared_per_warehouse" ON "ErpStockActivation"("tenantId", "warehouseId") WHERE "status" = 'PREPARED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpStockLot" ADD CONSTRAINT "ErpStockLot_shape"
    CHECK (char_length("lotCode") BETWEEN 1 AND 64 AND "lotCode" !~ '\s');
ALTER TABLE "ErpStockSerial" ADD CONSTRAINT "ErpStockSerial_shape"
    CHECK (char_length("serialCode") BETWEEN 1 AND 64 AND "serialCode" !~ '\s');

ALTER TABLE "ErpStockMovement" ADD CONSTRAINT "ErpStockMovement_shape"
    CHECK ("movementNumber" >= 1
       AND "lineCount" BETWEEN 1 AND 1000
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND ("orderReference" IS NULL OR char_length("orderReference") BETWEEN 1 AND 100)
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 100)
       AND (("sourceKind" = 'DIRECT') = ("sourceId" IS NULL))
       AND ("reversesMovementId" IS NULL OR ("kind" = 'CORRECTION' AND "sourceKind" = 'CORRECTION' AND "reversesMovementId" <> "id"))
       -- Taking stock over and correcting it are two people's.
       AND ((("kind" IN ('OPENING', 'CORRECTION') OR "sourceKind" = 'ACTIVATION')
                AND "approvedByUserId" IS NOT NULL AND "approvedByUserId" <> "createdByUserId")
         OR ("kind" NOT IN ('OPENING', 'CORRECTION') AND "sourceKind" <> 'ACTIVATION' AND "approvedByUserId" IS NULL))
       AND CASE "kind"
             WHEN 'OPENING' THEN "sourceKind" = 'ACTIVATION'
             WHEN 'RECEIPT' THEN "sourceKind" IN ('PURCHASE_ORDER', 'DIRECT')
             WHEN 'RESERVATION' THEN "sourceKind" IN ('SALES_ORDER', 'DIRECT', 'ACTIVATION')
             WHEN 'RELEASE' THEN "sourceKind" IN ('SALES_ORDER', 'DIRECT')
             WHEN 'DISPATCH' THEN "sourceKind" IN ('SALES_ORDER', 'DIRECT')
             WHEN 'CUSTOMER_RETURN' THEN "sourceKind" = 'SALES_ORDER'
             WHEN 'UNDELIVERED_RETURN' THEN "sourceKind" = 'SALES_ORDER'
             WHEN 'SUPPLIER_RETURN' THEN "sourceKind" IN ('PURCHASE_ORDER', 'DIRECT')
             WHEN 'TRANSFER_OUT' THEN "sourceKind" = 'TRANSFER'
             WHEN 'TRANSFER_IN' THEN "sourceKind" = 'TRANSFER'
             WHEN 'RELOCATION' THEN "sourceKind" = 'DIRECT'
             WHEN 'CORRECTION' THEN "sourceKind" IN ('CORRECTION', 'ACTIVATION')
             ELSE false
           END);

ALTER TABLE "ErpStockMovementLine" ADD CONSTRAINT "ErpStockMovementLine_shape"
    CHECK ("lineNo" >= 1
       AND ("lotId" IS NULL OR "serialId" IS NULL)
       AND (("lotId" IS NULL) = ("lotCode" IS NULL))
       AND (("serialId" IS NULL) = ("serialCode" IS NULL))
       AND "quantityText" ~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$'
       AND char_length("unitCode") BETWEEN 1 AND 40
       AND ("reversesLineId" IS NULL OR "kind" = 'CORRECTION')
       AND (("reservationId" IS NULL) = ("reservedDelta" = 0))
       AND CASE
             WHEN "kind" = 'RESERVATION' THEN "onHandDelta" = 0 AND "reservedDelta" > 0
             WHEN "kind" = 'RELEASE' THEN "onHandDelta" = 0 AND "reservedDelta" < 0
             WHEN "kind" IN ('OPENING', 'RECEIPT', 'CUSTOMER_RETURN', 'UNDELIVERED_RETURN', 'TRANSFER_IN')
                 THEN "onHandDelta" > 0 AND "reservedDelta" = 0
             WHEN "kind" IN ('DISPATCH', 'SUPPLIER_RETURN', 'TRANSFER_OUT')
                 THEN "onHandDelta" < 0 AND "reservedDelta" BETWEEN "onHandDelta" AND 0
             WHEN "kind" IN ('RELOCATION', 'CORRECTION') THEN "onHandDelta" <> 0 AND "reservedDelta" = 0
             ELSE false
           END);

ALTER TABLE "ErpStockBalance" ADD CONSTRAINT "ErpStockBalance_shape"
    CHECK ("reserved" >= 0 AND "reserved" <= "onHand"
       AND ("serialId" IS NULL OR "onHand" IN (0, 1))
       AND ("lotId" IS NULL OR "serialId" IS NULL)
       AND "balanceKey" = "warehouseId" || ':' || "binId" || ':' || "itemId" || ':' || coalesce("lotId", '-') || ':' || coalesce("serialId", '-'));

ALTER TABLE "ErpStockReservation" ADD CONSTRAINT "ErpStockReservation_shape"
    CHECK ("quantity" > 0 AND "consumed" >= 0 AND "released" >= 0
       AND "consumed" + "released" <= "quantity"
       AND "sourceKind" IN ('SALES_ORDER', 'DIRECT', 'ACTIVATION'));

ALTER TABLE "ErpStockActivation" ADD CONSTRAINT "ErpStockActivation_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{64}$' AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "version" >= 1
       AND jsonb_typeof("linesJson") = 'array'
       AND "emptyOpening" = (jsonb_array_length("linesJson") = 0)
       AND ("externalOutstandingRef" IS NULL OR char_length("externalOutstandingRef") BETWEEN 1 AND 100)
       AND (("status" = 'PREPARED' AND "decidedByUserId" IS NULL AND "decidedAt" IS NULL
                AND "movementId" IS NULL AND "reservationMovementId" IS NULL AND "writeOutMovementId" IS NULL AND NOT "outstandingAcknowledged")
         OR ("status" = 'APPROVED' AND "decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId" AND "decidedAt" IS NOT NULL
                AND ("movementId" IS NULL) = "emptyOpening")
         OR ("status" = 'REJECTED' AND "decidedByUserId" IS NOT NULL AND "decidedAt" IS NOT NULL
                AND "movementId" IS NULL AND "reservationMovementId" IS NULL AND "writeOutMovementId" IS NULL AND NOT "outstandingAcknowledged")));

ALTER TABLE "ErpStockCorrection" ADD CONSTRAINT "ErpStockCorrection_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{64}$' AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "version" >= 1 AND "correctionNumber" >= 1
       AND jsonb_typeof("linesJson") = 'array' AND jsonb_array_length("linesJson") BETWEEN 1 AND 1000
       AND ("supportRef" IS NULL OR char_length("supportRef") BETWEEN 1 AND 100)
       AND (("reasonCode" = 'REVERSAL') = ("reversesMovementId" IS NOT NULL))
       AND (("status" = 'PREPARED' AND "decidedByUserId" IS NULL AND "decidedAt" IS NULL AND "movementId" IS NULL)
         OR ("status" = 'APPROVED' AND "decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId"
                AND "decidedAt" IS NOT NULL AND "movementId" IS NOT NULL)
         OR ("status" = 'REJECTED' AND "decidedByUserId" IS NOT NULL AND "decidedAt" IS NOT NULL AND "movementId" IS NULL)));

ALTER TABLE "ErpCostEvent" ADD CONSTRAINT "ErpCostEvent_shape"
    CHECK ("quantity" <> 0 AND "kind" NOT IN ('RESERVATION', 'RELEASE', 'RELOCATION'));

-- ─── Written once ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_stock_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_STOCK_FIXED: % rows are written once', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_movement_fixed ON "ErpStockMovement";
CREATE TRIGGER erp_stock_movement_fixed BEFORE UPDATE ON "ErpStockMovement"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_fixed();
DROP TRIGGER IF EXISTS erp_stock_movement_line_fixed ON "ErpStockMovementLine";
CREATE TRIGGER erp_stock_movement_line_fixed BEFORE UPDATE ON "ErpStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_fixed();
DROP TRIGGER IF EXISTS erp_cost_event_fixed ON "ErpCostEvent";
CREATE TRIGGER erp_cost_event_fixed BEFORE UPDATE ON "ErpCostEvent"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_fixed();
DROP TRIGGER IF EXISTS erp_stock_lot_fixed ON "ErpStockLot";
CREATE TRIGGER erp_stock_lot_fixed BEFORE UPDATE ON "ErpStockLot"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_fixed();

-- What the journal decides is written by the line trigger and by nobody else.
CREATE OR REPLACE FUNCTION erp_stock_derived() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'ERP_STOCK_DERIVED: % is written by the stock journal', TG_TABLE_NAME;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_balance_derived ON "ErpStockBalance";
CREATE TRIGGER erp_stock_balance_derived BEFORE INSERT OR UPDATE ON "ErpStockBalance"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_derived();
DROP TRIGGER IF EXISTS erp_stock_reservation_derived ON "ErpStockReservation";
CREATE TRIGGER erp_stock_reservation_derived BEFORE INSERT OR UPDATE ON "ErpStockReservation"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_derived();
DROP TRIGGER IF EXISTS erp_cost_event_derived ON "ErpCostEvent";
CREATE TRIGGER erp_cost_event_derived BEFORE INSERT ON "ErpCostEvent"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_derived();

-- A serial is written unreceived; only the line trigger receives it.
CREATE OR REPLACE FUNCTION erp_stock_serial_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."receivedLineId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_STOCK_DERIVED: a serial is received by a movement';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'receivedLineId') IS DISTINCT FROM (to_jsonb(OLD) - 'receivedLineId') THEN
        RAISE EXCEPTION 'ERP_STOCK_FIXED: a serial never changes';
    END IF;
    IF pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'ERP_STOCK_DERIVED: a serial is received by a movement';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_serial_guard ON "ErpStockSerial";
CREATE TRIGGER erp_stock_serial_guard BEFORE INSERT OR UPDATE ON "ErpStockSerial"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_serial_guard();

-- A lot's expiry follows its item's rule, and goods alone have lots.
CREATE OR REPLACE FUNCTION erp_stock_lot_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    r RECORD;
BEGIN
    SELECT "tracking", "expiryTracked" INTO r FROM "ErpItemStockRule"
     WHERE "tenantId" = NEW."tenantId" AND "itemId" = NEW."itemId";
    IF r."tracking" IS NULL OR r."tracking" <> 'LOT' OR r."expiryTracked" <> (NEW."expiryDay" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_STOCK_TRACKING: a lot follows its item''s stock rule';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_lot_guard ON "ErpStockLot";
CREATE TRIGGER erp_stock_lot_guard BEFORE INSERT ON "ErpStockLot"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_lot_guard();

-- ─── A movement: in a warehouse ERP writes, from a source that allows it ───
CREATE OR REPLACE FUNCTION erp_stock_movement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    w RECORD;
    a RECORD;
    s RECORD;
    o RECORD;
    last_number int;
BEGIN
    -- A freeze, an archive and a hand-back update this row: they wait for the
    -- movements in flight, and a movement after them reads what they wrote.
    SELECT "warehouseCode", "status"::text AS status INTO w FROM "ErpWarehouse"
     WHERE "id" = NEW."warehouseId" AND "tenantId" = NEW."tenantId" FOR SHARE;
    IF w."warehouseCode" IS NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_MOVEMENT_INVALID: the warehouse is the workspace''s';
    END IF;
    IF w.status = 'ARCHIVED' THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_ARCHIVED: nothing moves in an archived warehouse';
    END IF;
    IF w.status = 'FROZEN' AND NOT (NEW."kind" = 'CORRECTION' AND NEW."sourceKind" = 'CORRECTION') THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FROZEN: only an approved correction moves a frozen warehouse';
    END IF;
    SELECT "writer"::text AS writer, "validFrom" INTO a FROM "ErpStockAuthority"
     WHERE "tenantId" = NEW."tenantId" AND "warehouseId" = NEW."warehouseId" AND "validTo" IS NULL;
    IF a.writer IS DISTINCT FROM 'ERP' THEN
        RAISE EXCEPTION 'ERP_STOCK_WRITER_EXTERNAL: another system writes this warehouse''s stock';
    END IF;
    IF NEW."occurredAt" < a."validFrom" THEN
        RAISE EXCEPTION 'ERP_STOCK_BEFORE_CUTOVER: a movement happens inside the open ERP window';
    END IF;
    IF NEW."occurredAt" > (now() AT TIME ZONE 'UTC') + interval '5 minutes' THEN
        RAISE EXCEPTION 'ERP_STOCK_MOVEMENT_INVALID: a movement is not in the future';
    END IF;

    IF NEW."sourceKind" = 'ACTIVATION' THEN
        SELECT * INTO s FROM "ErpStockActivation" WHERE "id" = NEW."sourceId" AND "tenantId" = NEW."tenantId";
        IF s."id" IS NULL OR s."status" <> 'APPROVED' OR s."warehouseId" <> NEW."warehouseId"
           OR s."preparedByUserId" <> NEW."createdByUserId" OR s."decidedByUserId" <> NEW."approvedByUserId"
           OR s."cutoverAt" <> NEW."occurredAt"
           OR NEW."id" IS DISTINCT FROM (CASE NEW."kind"
                WHEN 'OPENING' THEN s."movementId"
                WHEN 'RESERVATION' THEN s."reservationMovementId"
                ELSE s."writeOutMovementId" END)
           OR (NEW."kind" = 'OPENING' AND NEW."lineCount" <> jsonb_array_length(s."linesJson")) THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_APPROVED: an opening posts what an approved activation names';
        END IF;
    ELSIF NEW."sourceKind" = 'CORRECTION' THEN
        SELECT * INTO s FROM "ErpStockCorrection" WHERE "id" = NEW."sourceId" AND "tenantId" = NEW."tenantId";
        IF s."id" IS NULL OR s."status" <> 'APPROVED' OR s."warehouseId" <> NEW."warehouseId"
           OR s."preparedByUserId" <> NEW."createdByUserId" OR s."decidedByUserId" <> NEW."approvedByUserId"
           OR s."movementId" IS DISTINCT FROM NEW."id" OR s."occurredAt" <> NEW."occurredAt"
           OR s."reversesMovementId" IS DISTINCT FROM NEW."reversesMovementId"
           OR NEW."lineCount" <> jsonb_array_length(s."linesJson") THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_APPROVED: a correction posts what a second person approved';
        END IF;
    END IF;
    IF NEW."reversesMovementId" IS NOT NULL THEN
        SELECT * INTO o FROM "ErpStockMovement" WHERE "id" = NEW."reversesMovementId" AND "tenantId" = NEW."tenantId";
        IF o."id" IS NULL OR o."warehouseId" <> NEW."warehouseId" OR o."lineCount" <> NEW."lineCount"
           OR o."reversesMovementId" IS NOT NULL OR o."sourceKind" = 'ACTIVATION'
           -- An earlier window's movements are closed: a later opening counted what they left.
           OR o."occurredAt" < a."validFrom" OR NEW."occurredAt" < o."occurredAt"
           OR o."kind" NOT IN ('RECEIPT', 'DISPATCH', 'CUSTOMER_RETURN', 'UNDELIVERED_RETURN', 'SUPPLIER_RETURN', 'RELOCATION', 'CORRECTION') THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_REVERSIBLE: that movement is not undone by a correction';
        END IF;
        IF EXISTS (SELECT 1 FROM "ErpStockMovement" WHERE "tenantId" = NEW."tenantId" AND "reversesMovementId" = NEW."reversesMovementId") THEN
            RAISE EXCEPTION 'ERP_STOCK_ALREADY_REVERSED: a movement is undone once';
        END IF;
    END IF;

    -- Numbers are gapless; this lock is the last one a movement takes.
    PERFORM pg_advisory_xact_lock(hashtext('erp-stock-number:' || NEW."tenantId"));
    SELECT coalesce(max("movementNumber"), 0) INTO last_number FROM "ErpStockMovement" WHERE "tenantId" = NEW."tenantId";
    IF NEW."movementNumber" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_STOCK_NUMBER: the next movement is number %', last_number + 1;
    END IF;
    NEW."warehouseCode" := w."warehouseCode";
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_movement_guard ON "ErpStockMovement";
CREATE TRIGGER erp_stock_movement_guard BEFORE INSERT ON "ErpStockMovement"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_movement_guard();

-- ─── A line: what it may name, and what its kind may do ────────────────────
CREATE OR REPLACE FUNCTION erp_stock_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m RECORD;
    b RECORD;
    i RECORD;
    lot_code text;
    lot_expiry date;
    serial_code text;
    r RECORD;
    o RECORD;
    amount numeric;
    asked jsonb;
    rule text;
BEGIN
    SELECT * INTO m FROM "ErpStockMovement" WHERE "id" = NEW."movementId" AND "tenantId" = NEW."tenantId";
    IF m."id" IS NULL OR NEW."kind" <> m."kind" OR NEW."warehouseId" <> m."warehouseId" THEN
        RAISE EXCEPTION 'ERP_STOCK_MOVEMENT_INVALID: a line is its movement''s';
    END IF;
    IF NEW."lineNo" > m."lineCount" THEN
        RAISE EXCEPTION 'ERP_STOCK_FIXED: a movement has the lines it was written with';
    END IF;

    -- The item is held so that its tracking and its unit do not change under
    -- the first movement (their triggers take the row for update).
    -- The rule is read after the lock, in a statement of its own, so that a
    -- change this line waited for is the one it reads.
    SELECT it."sku", it."itemKind"::text AS item_kind, u."unitCode", u."quantityDecimals"
      INTO i
      FROM "ErpItem" it
      JOIN "ErpUnit" u ON u."id" = it."unitId" AND u."tenantId" = it."tenantId"
     WHERE it."id" = NEW."itemId" AND it."tenantId" = NEW."tenantId" FOR SHARE OF it;
    IF i."sku" IS NULL OR i.item_kind <> 'GOODS' THEN
        RAISE EXCEPTION 'ERP_ITEM_NOT_GOODS: only goods are kept in stock';
    END IF;
    SELECT "tracking"::text INTO rule FROM "ErpItemStockRule"
     WHERE "tenantId" = NEW."tenantId" AND "itemId" = NEW."itemId";
    SELECT * INTO b FROM "ErpBin"
     WHERE "id" = NEW."binId" AND "tenantId" = NEW."tenantId" AND "warehouseId" = NEW."warehouseId" FOR SHARE;
    IF b."id" IS NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_MOVEMENT_INVALID: the bin is the warehouse''s';
    END IF;
    IF NOT b."active" AND NEW."onHandDelta" > 0 THEN
        RAISE EXCEPTION 'ERP_BIN_INACTIVE: nothing is put into a retired bin';
    END IF;
    IF coalesce(rule, 'NONE') <> (CASE WHEN NEW."serialId" IS NOT NULL THEN 'SERIAL' WHEN NEW."lotId" IS NOT NULL THEN 'LOT' ELSE 'NONE' END) THEN
        RAISE EXCEPTION 'ERP_STOCK_TRACKING: a line names a lot or a serial as the item''s rule says';
    END IF;
    IF NEW."lotId" IS NOT NULL THEN
        SELECT "lotCode", "expiryDay" INTO lot_code, lot_expiry FROM "ErpStockLot" WHERE "id" = NEW."lotId" AND "tenantId" = NEW."tenantId" AND "itemId" = NEW."itemId";
        IF lot_code IS NULL THEN
            RAISE EXCEPTION 'ERP_STOCK_TRACKING: the lot is the item''s';
        END IF;
    END IF;
    IF NEW."serialId" IS NOT NULL THEN
        SELECT "serialCode" INTO serial_code FROM "ErpStockSerial" WHERE "id" = NEW."serialId" AND "tenantId" = NEW."tenantId" AND "itemId" = NEW."itemId";
        IF serial_code IS NULL THEN
            RAISE EXCEPTION 'ERP_STOCK_TRACKING: the serial is the item''s';
        END IF;
    END IF;
    NEW."itemSku" := i."sku";
    NEW."binCode" := b."binCode";
    NEW."lotCode" := lot_code;
    NEW."serialCode" := serial_code;
    NEW."balanceKey" := NEW."warehouseId" || ':' || NEW."binId" || ':' || NEW."itemId" || ':' || coalesce(NEW."lotId", '-') || ':' || coalesce(NEW."serialId", '-');

    -- The quantity is a whole number of the base unit's steps, and what was
    -- entered is worth it.
    amount := greatest(abs(NEW."onHandDelta"), abs(NEW."reservedDelta"));
    IF round(NEW."onHandDelta", i."quantityDecimals") <> NEW."onHandDelta"
       OR round(NEW."reservedDelta", i."quantityDecimals") <> NEW."reservedDelta" THEN
        RAISE EXCEPTION 'ERP_STOCK_QUANTITY: the item''s unit is not divided that far';
    END IF;
    IF NEW."unitCode" = i."unitCode" THEN
        IF NEW."quantityText"::numeric <> amount THEN
            RAISE EXCEPTION 'ERP_STOCK_QUANTITY: what was entered is not what moved';
        END IF;
    ELSIF NOT EXISTS (
        SELECT 1 FROM "ErpItemUnitConversion" c JOIN "ErpUnit" u ON u."id" = c."unitId" AND u."tenantId" = c."tenantId"
         WHERE c."tenantId" = NEW."tenantId" AND c."itemId" = NEW."itemId" AND u."unitCode" = NEW."unitCode"
           AND (c."active" OR m."sourceKind" <> 'DIRECT')
           AND NEW."quantityText"::numeric * c."numerator" = amount * c."denominator") THEN
        RAISE EXCEPTION 'ERP_STOCK_QUANTITY: what was entered is not what moved';
    END IF;

    -- Quarantined and expired stock is on hand and never available.
    IF NEW."kind" IN ('RESERVATION', 'DISPATCH') THEN
        IF b."binUse" <> 'STORAGE' THEN
            RAISE EXCEPTION 'ERP_STOCK_QUARANTINED: quarantined stock is not available';
        END IF;
        IF lot_expiry < (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Sofia')::date THEN
            RAISE EXCEPTION 'ERP_STOCK_LOT_EXPIRED: an expired lot is not available';
        END IF;
    END IF;

    -- What is held is released or consumed only through its reservation, and
    -- a sales order's only by that order.
    IF NEW."reservedDelta" < 0 THEN
        SELECT * INTO r FROM "ErpStockReservation" WHERE "id" = NEW."reservationId" AND "tenantId" = NEW."tenantId" FOR UPDATE;
        IF r."id" IS NULL OR r."balanceKey" <> NEW."balanceKey"
           OR (r."sourceKind" = 'SALES_ORDER' AND (m."sourceKind" <> 'SALES_ORDER' OR m."sourceId" <> r."sourceId")) THEN
            RAISE EXCEPTION 'ERP_STOCK_RESERVATION_INVALID: a line names a reservation it may use';
        END IF;
    END IF;

    -- An opening and a correction move what was approved, line for line; a
    -- reversal is the exact inverse of the line it names.
    IF NEW."kind" = 'OPENING' OR m."sourceKind" = 'CORRECTION' THEN
        SELECT "linesJson" INTO asked FROM "ErpStockActivation" WHERE m."sourceKind" = 'ACTIVATION' AND "id" = m."sourceId"
        UNION ALL
        SELECT "linesJson" FROM "ErpStockCorrection" WHERE m."sourceKind" = 'CORRECTION' AND "id" = m."sourceId";
        asked := asked -> (NEW."lineNo" - 1);
        IF ((asked ->> 'itemId' = NEW."itemId" AND asked ->> 'binId' = NEW."binId"
                AND (asked ->> 'lotCode') IS NOT DISTINCT FROM NEW."lotCode"
                AND (asked ->> 'serialCode') IS NOT DISTINCT FROM NEW."serialCode"
                AND (asked ->> 'reversesLineId') IS NOT DISTINCT FROM NEW."reversesLineId"
                AND (asked ->> 'quantity')::numeric = NEW."onHandDelta") IS NOT TRUE) THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_APPROVED: a line moves what was approved';
        END IF;
    ELSIF m."sourceKind" = 'ACTIVATION' AND NEW."kind" = 'RESERVATION' THEN
        IF NOT EXISTS (
            SELECT 1 FROM "ErpStockActivation" v, jsonb_array_elements(v."linesJson") e
             WHERE v."id" = m."sourceId" AND e ->> 'itemId' = NEW."itemId" AND e ->> 'binId' = NEW."binId"
               AND (e ->> 'lotCode') IS NOT DISTINCT FROM NEW."lotCode"
               AND (e ->> 'serialCode') IS NOT DISTINCT FROM NEW."serialCode"
               AND (e ->> 'externalReserved')::numeric = NEW."reservedDelta") THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_APPROVED: a line holds what was approved';
        END IF;
    ELSIF m."sourceKind" = 'ACTIVATION' AND NEW."onHandDelta" > 0 THEN
        RAISE EXCEPTION 'ERP_STOCK_NOT_APPROVED: an activation only writes out what an earlier window left';
    END IF;
    IF (m."reversesMovementId" IS NULL) <> (NEW."reversesLineId" IS NULL) THEN
        RAISE EXCEPTION 'ERP_STOCK_NOT_REVERSIBLE: a reversal undoes every line, and nothing else does';
    END IF;
    IF NEW."reversesLineId" IS NOT NULL THEN
        SELECT * INTO o FROM "ErpStockMovementLine" WHERE "id" = NEW."reversesLineId" AND "tenantId" = NEW."tenantId";
        IF o."id" IS NULL OR o."movementId" <> m."reversesMovementId" OR o."balanceKey" <> NEW."balanceKey"
           OR o."onHandDelta" <> -NEW."onHandDelta" THEN
            RAISE EXCEPTION 'ERP_STOCK_NOT_REVERSIBLE: a reversal is the exact inverse of its line';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_line_guard ON "ErpStockMovementLine";
CREATE TRIGGER erp_stock_line_guard BEFORE INSERT ON "ErpStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_line_guard();

-- ─── What a line does: the balance, the reservation, the serial, the cost ──
CREATE OR REPLACE FUNCTION erp_stock_line_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m RECORD;
    bal RECORD;
    received text;
BEGIN
    SELECT * INTO m FROM "ErpStockMovement" WHERE "id" = NEW."movementId";

    IF NEW."serialId" IS NOT NULL AND NEW."onHandDelta" > 0 AND EXISTS (
        SELECT 1 FROM "ErpStockBalance" WHERE "tenantId" = NEW."tenantId" AND "serialId" = NEW."serialId" AND "onHand" > 0) THEN
        RAISE EXCEPTION 'ERP_STOCK_SERIAL_ON_HAND: that serial is already on hand';
    END IF;

    IF NEW."kind" = 'RESERVATION' THEN
        INSERT INTO "ErpStockReservation" ("id", "tenantId", "sourceKind", "sourceId", "sourceLineId", "movementLineId", "orderReference",
            "balanceKey", "warehouseId", "binId", "itemId", "lotId", "serialId", "quantity", "createdByUserId")
        VALUES (NEW."reservationId", NEW."tenantId", m."sourceKind", coalesce(m."sourceId", m."id"), NEW."sourceLineId", NEW."id", m."orderReference",
            NEW."balanceKey", NEW."warehouseId", NEW."binId", NEW."itemId", NEW."lotId", NEW."serialId", NEW."reservedDelta", m."createdByUserId");
    ELSIF NEW."reservedDelta" < 0 THEN
        UPDATE "ErpStockReservation"
           SET "released" = "released" + CASE WHEN NEW."kind" = 'RELEASE' THEN -NEW."reservedDelta" ELSE 0 END,
               "consumed" = "consumed" + CASE WHEN NEW."kind" = 'RELEASE' THEN 0 ELSE -NEW."reservedDelta" END
         WHERE "id" = NEW."reservationId" AND "tenantId" = NEW."tenantId"
           AND "quantity" - "consumed" - "released" >= -NEW."reservedDelta";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_STOCK_RESERVATION_SPENT: less than that is still reserved';
        END IF;
    END IF;

    SELECT "id", "onHand", "reserved" INTO bal FROM "ErpStockBalance"
     WHERE "tenantId" = NEW."tenantId" AND "balanceKey" = NEW."balanceKey" FOR UPDATE;
    IF coalesce(bal."onHand", 0) + NEW."onHandDelta" < 0
       OR coalesce(bal."reserved", 0) + NEW."reservedDelta" < 0
       OR coalesce(bal."reserved", 0) + NEW."reservedDelta" > coalesce(bal."onHand", 0) + NEW."onHandDelta" THEN
        RAISE EXCEPTION 'ERP_STOCK_INSUFFICIENT: not that much is on hand and free';
    END IF;
    IF bal."id" IS NULL THEN
        INSERT INTO "ErpStockBalance" ("id", "tenantId", "balanceKey", "warehouseId", "binId", "itemId", "lotId", "serialId", "onHand", "reserved", "lastMovementAt")
        VALUES (gen_random_uuid()::text, NEW."tenantId", NEW."balanceKey", NEW."warehouseId", NEW."binId", NEW."itemId", NEW."lotId", NEW."serialId",
                NEW."onHandDelta", NEW."reservedDelta", m."occurredAt");
    ELSE
        UPDATE "ErpStockBalance"
           SET "onHand" = "onHand" + NEW."onHandDelta", "reserved" = "reserved" + NEW."reservedDelta",
               "lastMovementAt" = greatest("lastMovementAt", m."occurredAt")
         WHERE "id" = bal."id";
    END IF;

    IF NEW."serialId" IS NOT NULL THEN
        SELECT "receivedLineId" INTO received FROM "ErpStockSerial" WHERE "id" = NEW."serialId" FOR UPDATE;
        IF NEW."kind" IN ('RECEIPT', 'OPENING') THEN
            IF received IS NOT NULL THEN
                RAISE EXCEPTION 'ERP_STOCK_SERIAL_RECEIVED: that serial was already received';
            END IF;
            UPDATE "ErpStockSerial" SET "receivedLineId" = NEW."id" WHERE "id" = NEW."serialId";
        ELSIF NEW."kind" = 'CORRECTION' AND NEW."onHandDelta" > 0 AND received IS NULL THEN
            UPDATE "ErpStockSerial" SET "receivedLineId" = NEW."id" WHERE "id" = NEW."serialId";
        ELSIF received IS NOT NULL AND (NEW."reversesLineId" = received OR NEW."kind" = 'SUPPLIER_RETURN'
              OR (NEW."kind" = 'CORRECTION' AND m."sourceKind" = 'ACTIVATION')) THEN
            -- Its receipt was undone, or the unit left ERP's stock for good.
            UPDATE "ErpStockSerial" SET "receivedLineId" = NULL WHERE "id" = NEW."serialId";
        END IF;
    END IF;

    IF NEW."onHandDelta" <> 0 AND NEW."kind" <> 'RELOCATION' THEN
        INSERT INTO "ErpCostEvent" ("id", "tenantId", "movementLineId", "kind", "itemId", "warehouseId", "quantity", "occurredAt")
        VALUES (gen_random_uuid()::text, NEW."tenantId", NEW."id", NEW."kind", NEW."itemId", NEW."warehouseId", NEW."onHandDelta", m."occurredAt");
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_line_apply ON "ErpStockMovementLine";
CREATE TRIGGER erp_stock_line_apply AFTER INSERT ON "ErpStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_line_apply();

-- ─── At commit: every line is there, a relocation loses nothing, and what
-- was approved was posted ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_stock_movement_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM "ErpStockMovementLine" WHERE "tenantId" = NEW."tenantId" AND "movementId" = NEW."id") <> NEW."lineCount" THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: a movement has % lines', NEW."lineCount";
    END IF;
    IF NEW."kind" = 'RELOCATION' AND EXISTS (
        SELECT 1 FROM "ErpStockMovementLine" WHERE "tenantId" = NEW."tenantId" AND "movementId" = NEW."id"
         GROUP BY "itemId", "lotId", "serialId" HAVING sum("onHandDelta") <> 0) THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: a relocation puts down what it picks up';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_movement_complete ON "ErpStockMovement";
CREATE CONSTRAINT TRIGGER erp_stock_movement_complete AFTER INSERT ON "ErpStockMovement"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_stock_movement_complete();

CREATE OR REPLACE FUNCTION erp_stock_decision_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    named text[];
BEGIN
    IF NEW."status" <> 'APPROVED' THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME = 'ErpStockActivation' THEN
        named := array_remove(ARRAY[to_jsonb(NEW) ->> 'movementId', to_jsonb(NEW) ->> 'reservationMovementId', to_jsonb(NEW) ->> 'writeOutMovementId'], NULL);
        IF NOT EXISTS (SELECT 1 FROM "ErpStockAuthority" WHERE "tenantId" = NEW."tenantId" AND "activationId" = NEW."id") THEN
            RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: an approved activation opens the ERP window';
        END IF;
    ELSE
        named := ARRAY[to_jsonb(NEW) ->> 'movementId'];
    END IF;
    IF (SELECT count(*) FROM "ErpStockMovement" WHERE "tenantId" = NEW."tenantId" AND "id" = ANY (named)) <> cardinality(named) THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: what is approved is posted with it';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_activation_posted ON "ErpStockActivation";
CREATE CONSTRAINT TRIGGER erp_stock_activation_posted AFTER UPDATE ON "ErpStockActivation"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_stock_decision_posted();
DROP TRIGGER IF EXISTS erp_stock_correction_posted ON "ErpStockCorrection";
CREATE CONSTRAINT TRIGGER erp_stock_correction_posted AFTER UPDATE ON "ErpStockCorrection"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_stock_decision_posted();

-- ─── An activation and a correction: prepared, then decided once ───────────
CREATE OR REPLACE FUNCTION erp_stock_decision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    decides text[] := ARRAY['status', 'decidedByUserId', 'decidedAt', 'movementId', 'reservationMovementId',
                            'writeOutMovementId', 'outstandingAcknowledged', 'version'];
    outstanding boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PREPARED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_STOCK_DECISION_FIXED: it begins prepared';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'PREPARED' THEN
        RAISE EXCEPTION 'ERP_STOCK_DECISION_FIXED: it was already decided';
    END IF;
    IF (to_jsonb(NEW) - decides) IS DISTINCT FROM (to_jsonb(OLD) - decides)
       OR NEW."status" = 'PREPARED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_STOCK_DECISION_FIXED: what was prepared never changes';
    END IF;
    IF NEW."status" = 'APPROVED' AND TG_TABLE_NAME = 'ErpStockActivation' THEN
        SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(to_jsonb(NEW) -> 'linesJson') e
                        WHERE (e ->> 'externalReserved')::numeric > 0) INTO outstanding;
        IF outstanding AND NOT (to_jsonb(NEW) ->> 'outstandingAcknowledged')::boolean THEN
            RAISE EXCEPTION 'ERP_STOCK_OUTSTANDING: outstanding external reservations are taken over before the cutover';
        END IF;
        IF outstanding <> ((to_jsonb(NEW) ->> 'reservationMovementId') IS NOT NULL) THEN
            RAISE EXCEPTION 'ERP_STOCK_OUTSTANDING: outstanding external reservations are posted with the opening';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_activation_guard ON "ErpStockActivation";
CREATE TRIGGER erp_stock_activation_guard BEFORE INSERT OR UPDATE ON "ErpStockActivation"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_decision_guard();
DROP TRIGGER IF EXISTS erp_stock_correction_guard ON "ErpStockCorrection";
CREATE TRIGGER erp_stock_correction_guard BEFORE INSERT OR UPDATE ON "ErpStockCorrection"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_decision_guard();

-- ─── What P25.1a left for the journal ──────────────────────────────────────
-- A bin holding ERP's stock stays in use. The row lock an update takes makes
-- it wait for the movements into this bin.
CREATE OR REPLACE FUNCTION erp_bin_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- The share lock makes a concurrent archive wait for this bin.
        PERFORM 1 FROM "ErpWarehouse" w
          WHERE w."tenantId" = NEW."tenantId" AND w."id" = NEW."warehouseId" AND w."status" <> 'ARCHIVED' FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_BIN_WAREHOUSE: a bin is added to a warehouse in use';
        END IF;
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BIN_FIXED: a bin starts at version one';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'active' - 'version' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'active' - 'version' - 'updatedAt') THEN
        RAISE EXCEPTION 'ERP_BIN_FIXED: a bin keeps its warehouse, its code and its use';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BIN_FIXED: a change moves the version by one';
    END IF;
    IF OLD."active" AND NOT NEW."active" AND EXISTS (
        SELECT 1 FROM "ErpStockBalance" b
          JOIN "ErpStockAuthority" a ON a."tenantId" = b."tenantId" AND a."warehouseId" = b."warehouseId"
                                    AND a."validTo" IS NULL AND a."writer" = 'ERP'
         WHERE b."tenantId" = NEW."tenantId" AND b."binId" = NEW."id" AND b."onHand" > 0) THEN
        RAISE EXCEPTION 'ERP_BIN_HOLDS_STOCK: a bin holding stock stays in use';
    END IF;
    RETURN NEW;
END;
$$;

-- An ERP window is opened by an approved activation of this warehouse, at its
-- cutover, once; and closed only when nothing is held or on the way.
CREATE OR REPLACE FUNCTION erp_stock_authority_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- The warehouse row makes two openings, and a closing and the movements in
    -- flight, take turns; the reads after it see what the first committed.
    PERFORM 1 FROM "ErpWarehouse" w
      WHERE w."tenantId" = NEW."tenantId" AND w."id" = NEW."warehouseId" FOR NO KEY UPDATE;
    IF TG_OP = 'INSERT' THEN
        IF NEW."validTo" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_FIXED: a window is opened open';
        END IF;
        IF NEW."writer" = 'ERP' AND (NOT EXISTS (
                SELECT 1 FROM "ErpStockActivation" v
                 WHERE v."tenantId" = NEW."tenantId" AND v."id" = NEW."activationId" AND v."warehouseId" = NEW."warehouseId"
                   AND v."status" = 'APPROVED' AND v."cutoverAt" = NEW."validFrom")
            OR EXISTS (SELECT 1 FROM "ErpStockAuthority" a
                        WHERE a."tenantId" = NEW."tenantId" AND a."activationId" = NEW."activationId")) THEN
            RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_ACTIVATION: only an approved activation opens an ERP window';
        END IF;
        IF EXISTS (SELECT 1 FROM "ErpStockAuthority" a
                    WHERE a."tenantId" = NEW."tenantId" AND a."warehouseId" = NEW."warehouseId"
                      AND (a."validTo" IS NULL OR a."validTo" > NEW."validFrom")) THEN
            RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_OVERLAP: another window covers this time';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'validTo') IS DISTINCT FROM (to_jsonb(OLD) - 'validTo') OR OLD."validTo" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_FIXED: a window is only closed, once';
    END IF;
    IF OLD."writer" = 'ERP' THEN
        IF EXISTS (SELECT 1 FROM "ErpStockBalance" b
                    WHERE b."tenantId" = NEW."tenantId" AND b."warehouseId" = NEW."warehouseId" AND b."reserved" > 0) THEN
            RAISE EXCEPTION 'ERP_STOCK_HANDBACK_RESERVED: reserved stock is dispatched or released first';
        END IF;
        IF EXISTS (SELECT 1 FROM "ErpStockMovement" v
                     JOIN "ErpStockMovementLine" l ON l."tenantId" = v."tenantId" AND l."movementId" = v."id"
                    WHERE v."tenantId" = NEW."tenantId" AND v."sourceKind" = 'TRANSFER'
                    GROUP BY v."sourceId"
                   HAVING bool_or(v."warehouseId" = NEW."warehouseId") AND sum(l."onHandDelta") <> 0) THEN
            RAISE EXCEPTION 'ERP_STOCK_HANDBACK_IN_TRANSIT: a transfer is received or resolved first';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- Tracking is chosen before the first movement and kept after it. The item's
-- row makes a first movement and this change take turns.
CREATE OR REPLACE FUNCTION erp_item_stock_rule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "ErpItem" i WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId" FOR NO KEY UPDATE;
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i
                        WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_ITEM_NOT_GOODS: only goods are kept in stock';
        END IF;
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_ITEM_STOCK_RULE_FIXED: a rule starts at version one';
        END IF;
    ELSIF (to_jsonb(NEW) - 'tracking' - 'expiryTracked' - 'version' - 'updatedAt')
          IS DISTINCT FROM (to_jsonb(OLD) - 'tracking' - 'expiryTracked' - 'version' - 'updatedAt')
          OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ITEM_STOCK_RULE_FIXED: a rule keeps its item and moves its version by one';
    END IF;
    IF (CASE WHEN TG_OP = 'INSERT' THEN NEW."tracking" <> 'NONE'
            ELSE (NEW."tracking", NEW."expiryTracked") IS DISTINCT FROM (OLD."tracking", OLD."expiryTracked") END)
       AND EXISTS (SELECT 1 FROM "ErpStockMovementLine" l WHERE l."tenantId" = NEW."tenantId" AND l."itemId" = NEW."itemId") THEN
        RAISE EXCEPTION 'ERP_ITEM_TRACKING_FIXED: tracking is kept once the item has moved';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── Grants: a journal is only added to ───────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpStockLot", "ErpStockSerial", "ErpStockMovement", "ErpStockMovementLine", "ErpStockBalance", "ErpStockReservation", "ErpStockActivation", "ErpStockCorrection", "ErpCostEvent" TO app_user;
        GRANT UPDATE ON "ErpStockSerial", "ErpStockBalance", "ErpStockReservation", "ErpStockActivation", "ErpStockCorrection" TO app_user;
        REVOKE UPDATE ON "ErpStockLot", "ErpStockMovement", "ErpStockMovementLine", "ErpCostEvent" FROM app_user;
        REVOKE DELETE ON "ErpStockLot", "ErpStockSerial", "ErpStockMovement", "ErpStockMovementLine", "ErpStockBalance", "ErpStockReservation", "ErpStockActivation", "ErpStockCorrection", "ErpCostEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpStockLot', 'ErpStockSerial', 'ErpStockMovement', 'ErpStockMovementLine', 'ErpStockBalance', 'ErpStockReservation', 'ErpStockActivation', 'ErpStockCorrection', 'ErpCostEvent']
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
