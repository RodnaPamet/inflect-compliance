-- Stock costing and the stock evidence export (Inflect Business P26,
-- erp-costing.prisma). Quantities stay the stock journal's (P25): these tables
-- say what the stock is worth, which entries of the books said so, and what was
-- exported from them. Nothing here changes a stock movement.
--
-- The rules the database holds for every writer: a stock movement line is
-- valued once and in full; an entry balances, moves its pool by its own value
-- and never below nothing; first-in-first-out layers hold what the pool holds;
-- an approved cost, a posted batch and an export are never rewritten; one
-- person approves alone only where the company's setting allows it; a month
-- closes only when its stock is valued and posted.

CREATE TABLE "ErpCostClass" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostClass_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpItemCostClass" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "costClassId" TEXT NOT NULL,
    "assignedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpItemCostClass_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpWarehouseBook" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "startAfterNumber" INTEGER NOT NULL,
    "openingDay" DATE NOT NULL,
    "openingCount" INTEGER NOT NULL,
    "assignedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpWarehouseBook_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostPolicy" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "costClassId" TEXT,
    "revision" INTEGER NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "costMethod" TEXT NOT NULL,
    "inventoryAccount" TEXT NOT NULL,
    "costOfSalesAccount" TEXT NOT NULL,
    "receivedAccount" TEXT NOT NULL,
    "gainAccount" TEXT NOT NULL,
    "lossAccount" TEXT NOT NULL,
    "writeDownAccount" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "policyStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostingState" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "throughMovementNumber" INTEGER NOT NULL DEFAULT 0,
    "lastEntryNo" INTEGER NOT NULL DEFAULT 0,
    "lastBatchNo" INTEGER NOT NULL DEFAULT 0,
    "lastAdjustmentNo" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpCostingState_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpValuePool" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "costMethod" TEXT NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "valueMinor" INTEGER NOT NULL DEFAULT 0,
    "writtenDownMinor" INTEGER NOT NULL DEFAULT 0,
    "lastEntryNo" INTEGER NOT NULL DEFAULT 0,
    "lastEntryDay" DATE,
    "layerCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpValuePool_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpValueEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "entryNo" INTEGER NOT NULL,
    "poolId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "effect" TEXT NOT NULL,
    "quantityDelta" DECIMAL(20,6) NOT NULL,
    "valueDeltaMinor" INTEGER NOT NULL,
    "writtenDownDelta" INTEGER NOT NULL DEFAULT 0,
    "quantityAfter" DECIMAL(20,6) NOT NULL,
    "valueAfterMinor" INTEGER NOT NULL,
    "entryDay" DATE NOT NULL,
    "occurredDay" DATE NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "movementLineId" TEXT,
    "movementNumber" INTEGER,
    "undoesEntryId" TEXT,
    "purchaseOrderLineId" TEXT,
    "salesOrderLineId" TEXT,
    "transferLineId" TEXT,
    "billMatchLineId" TEXT,
    "adjustmentLineId" TEXT,
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpValueEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpValueEntryLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountRole" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,

    CONSTRAINT "ErpValueEntryLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostLayer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "poolId" TEXT NOT NULL,
    "layerNo" INTEGER NOT NULL,
    "originEntryId" TEXT NOT NULL,
    "purchaseOrderLineId" TEXT,
    "acquiredDay" DATE NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "valueMinor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostLayer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostLayerMove" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "layerId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "quantityDelta" DECIMAL(20,6) NOT NULL,
    "valueDeltaMinor" INTEGER NOT NULL,

    CONSTRAINT "ErpCostLayerMove_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostHold" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "movementLineId" TEXT,
    "movementNumber" INTEGER NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "occurredDay" DATE NOT NULL,
    "holdCode" TEXT NOT NULL,
    "statedLineId" TEXT,
    "clearedByEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostHold_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostAdjustment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "adjustmentNo" INTEGER NOT NULL,
    "adjustmentKind" TEXT NOT NULL,
    "shareBasis" TEXT,
    "adjustmentDay" DATE NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "otherAccount" TEXT,
    "causeCode" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceSha256" TEXT,
    "contentHash" TEXT NOT NULL,
    "adjustmentStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCostAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpCostAdjustmentLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "adjustmentId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,

    CONSTRAINT "ErpCostAdjustmentLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpValueBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "batchNo" INTEGER NOT NULL,
    "entryDay" DATE NOT NULL,
    "entryCount" INTEGER NOT NULL,
    "fromEntryNo" INTEGER NOT NULL,
    "toEntryNo" INTEGER NOT NULL,
    "totalsJson" JSONB NOT NULL,
    "contentHash" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "batchStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "journalId" TEXT,
    "startedByUserId" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpValueBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStockExport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "exportNumber" INTEGER NOT NULL,
    "seriesId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "warehouseIds" TEXT[],
    "auditRef" TEXT,
    "clientRef" TEXT,
    "requestRef" TEXT,
    "throughEntryNo" INTEGER NOT NULL,
    "ledgerThroughNo" INTEGER NOT NULL,
    "progressJson" JSONB NOT NULL,
    "manifestText" TEXT,
    "manifestSha256" TEXT,
    "changesJson" JSONB,
    "exportStatus" TEXT NOT NULL DEFAULT 'BUILDING',
    "preparedByUserId" TEXT NOT NULL,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockExport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStockExportFile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "exportId" TEXT NOT NULL,
    "fileKind" TEXT NOT NULL,
    "exportFileName" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "controlsJson" JSONB NOT NULL,
    "contentSha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "fileStorageKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockExportFile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStockExportPart" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "exportId" TEXT NOT NULL,
    "fileKind" TEXT NOT NULL,
    "partNo" INTEGER NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "partSha256" TEXT NOT NULL,
    "partCsv" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockExportPart_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErpCostClass_tenantId_code_key" ON "ErpCostClass"("tenantId", "code");

CREATE INDEX "ErpItemCostClass_tenantId_costClassId_idx" ON "ErpItemCostClass"("tenantId", "costClassId");

CREATE UNIQUE INDEX "ErpItemCostClass_tenantId_itemId_key" ON "ErpItemCostClass"("tenantId", "itemId");

CREATE INDEX "ErpWarehouseBook_tenantId_bookId_idx" ON "ErpWarehouseBook"("tenantId", "bookId");

CREATE UNIQUE INDEX "ErpWarehouseBook_tenantId_warehouseId_key" ON "ErpWarehouseBook"("tenantId", "warehouseId");

CREATE INDEX "ErpCostPolicy_tenantId_bookId_policyStatus_effectiveFrom_idx" ON "ErpCostPolicy"("tenantId", "bookId", "policyStatus", "effectiveFrom");

CREATE UNIQUE INDEX "ErpCostPolicy_tenantId_commandId_key" ON "ErpCostPolicy"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpCostPolicy_tenantId_bookId_revision_key" ON "ErpCostPolicy"("tenantId", "bookId", "revision");

CREATE UNIQUE INDEX "ErpCostingState_tenantId_bookId_key" ON "ErpCostingState"("tenantId", "bookId");

CREATE INDEX "ErpValuePool_tenantId_itemId_idx" ON "ErpValuePool"("tenantId", "itemId");

CREATE UNIQUE INDEX "ErpValuePool_tenantId_id_key" ON "ErpValuePool"("tenantId", "id");

CREATE UNIQUE INDEX "ErpValuePool_tenantId_bookId_warehouseId_itemId_key" ON "ErpValuePool"("tenantId", "bookId", "warehouseId", "itemId");

CREATE INDEX "ErpValueEntry_tenantId_poolId_entryNo_idx" ON "ErpValueEntry"("tenantId", "poolId", "entryNo");

CREATE INDEX "ErpValueEntry_tenantId_bookId_entryDay_idx" ON "ErpValueEntry"("tenantId", "bookId", "entryDay");

CREATE INDEX "ErpValueEntry_tenantId_batchId_idx" ON "ErpValueEntry"("tenantId", "batchId");

CREATE INDEX "ErpValueEntry_tenantId_purchaseOrderLineId_idx" ON "ErpValueEntry"("tenantId", "purchaseOrderLineId");

CREATE INDEX "ErpValueEntry_tenantId_salesOrderLineId_idx" ON "ErpValueEntry"("tenantId", "salesOrderLineId");

CREATE INDEX "ErpValueEntry_tenantId_transferLineId_idx" ON "ErpValueEntry"("tenantId", "transferLineId");

CREATE INDEX "ErpValueEntry_tenantId_billMatchLineId_idx" ON "ErpValueEntry"("tenantId", "billMatchLineId");

CREATE INDEX "ErpValueEntry_tenantId_adjustmentLineId_idx" ON "ErpValueEntry"("tenantId", "adjustmentLineId");

CREATE INDEX "ErpValueEntry_tenantId_undoesEntryId_idx" ON "ErpValueEntry"("tenantId", "undoesEntryId");

CREATE UNIQUE INDEX "ErpValueEntry_tenantId_id_key" ON "ErpValueEntry"("tenantId", "id");

CREATE UNIQUE INDEX "ErpValueEntry_tenantId_bookId_entryNo_key" ON "ErpValueEntry"("tenantId", "bookId", "entryNo");

CREATE UNIQUE INDEX "ErpValueEntry_tenantId_movementLineId_key" ON "ErpValueEntry"("tenantId", "movementLineId");

CREATE UNIQUE INDEX "ErpValueEntryLine_tenantId_entryId_lineNo_key" ON "ErpValueEntryLine"("tenantId", "entryId", "lineNo");

CREATE INDEX "ErpCostLayer_tenantId_originEntryId_idx" ON "ErpCostLayer"("tenantId", "originEntryId");

CREATE INDEX "ErpCostLayer_tenantId_purchaseOrderLineId_idx" ON "ErpCostLayer"("tenantId", "purchaseOrderLineId");

CREATE UNIQUE INDEX "ErpCostLayer_tenantId_id_key" ON "ErpCostLayer"("tenantId", "id");

CREATE UNIQUE INDEX "ErpCostLayer_tenantId_poolId_layerNo_key" ON "ErpCostLayer"("tenantId", "poolId", "layerNo");

CREATE INDEX "ErpCostLayerMove_tenantId_layerId_idx" ON "ErpCostLayerMove"("tenantId", "layerId");

CREATE UNIQUE INDEX "ErpCostLayerMove_tenantId_entryId_layerId_key" ON "ErpCostLayerMove"("tenantId", "entryId", "layerId");

CREATE INDEX "ErpCostHold_tenantId_bookId_clearedByEntryId_movementNumber_idx" ON "ErpCostHold"("tenantId", "bookId", "clearedByEntryId", "movementNumber");

CREATE INDEX "ErpCostHold_tenantId_warehouseId_itemId_idx" ON "ErpCostHold"("tenantId", "warehouseId", "itemId");

CREATE UNIQUE INDEX "ErpCostHold_tenantId_movementLineId_key" ON "ErpCostHold"("tenantId", "movementLineId");

CREATE INDEX "ErpCostAdjustment_tenantId_bookId_adjustmentStatus_createdA_idx" ON "ErpCostAdjustment"("tenantId", "bookId", "adjustmentStatus", "createdAt");

CREATE UNIQUE INDEX "ErpCostAdjustment_tenantId_id_key" ON "ErpCostAdjustment"("tenantId", "id");

CREATE UNIQUE INDEX "ErpCostAdjustment_tenantId_commandId_key" ON "ErpCostAdjustment"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpCostAdjustment_tenantId_bookId_adjustmentNo_key" ON "ErpCostAdjustment"("tenantId", "bookId", "adjustmentNo");

CREATE INDEX "ErpCostAdjustmentLine_tenantId_targetId_idx" ON "ErpCostAdjustmentLine"("tenantId", "targetId");

CREATE UNIQUE INDEX "ErpCostAdjustmentLine_tenantId_id_key" ON "ErpCostAdjustmentLine"("tenantId", "id");

CREATE UNIQUE INDEX "ErpCostAdjustmentLine_tenantId_adjustmentId_lineNo_key" ON "ErpCostAdjustmentLine"("tenantId", "adjustmentId", "lineNo");

CREATE INDEX "ErpValueBatch_tenantId_bookId_batchStatus_idx" ON "ErpValueBatch"("tenantId", "bookId", "batchStatus");

CREATE INDEX "ErpValueBatch_tenantId_journalId_idx" ON "ErpValueBatch"("tenantId", "journalId");

CREATE UNIQUE INDEX "ErpValueBatch_tenantId_bookId_batchNo_key" ON "ErpValueBatch"("tenantId", "bookId", "batchNo");

CREATE INDEX "ErpStockExport_tenantId_bookId_createdAt_idx" ON "ErpStockExport"("tenantId", "bookId", "createdAt");

CREATE UNIQUE INDEX "ErpStockExport_tenantId_id_key" ON "ErpStockExport"("tenantId", "id");

CREATE UNIQUE INDEX "ErpStockExport_tenantId_commandId_key" ON "ErpStockExport"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpStockExport_tenantId_bookId_exportNumber_key" ON "ErpStockExport"("tenantId", "bookId", "exportNumber");

CREATE UNIQUE INDEX "ErpStockExport_tenantId_seriesId_revision_key" ON "ErpStockExport"("tenantId", "seriesId", "revision");

CREATE UNIQUE INDEX "ErpStockExportFile_tenantId_exportId_fileKind_key" ON "ErpStockExportFile"("tenantId", "exportId", "fileKind");

CREATE UNIQUE INDEX "ErpStockExportPart_tenantId_exportId_fileKind_partNo_key" ON "ErpStockExportPart"("tenantId", "exportId", "fileKind", "partNo");

ALTER TABLE "ErpCostClass" ADD CONSTRAINT "ErpCostClass_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpItemCostClass" ADD CONSTRAINT "ErpItemCostClass_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpWarehouseBook" ADD CONSTRAINT "ErpWarehouseBook_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostPolicy" ADD CONSTRAINT "ErpCostPolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostingState" ADD CONSTRAINT "ErpCostingState_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpValuePool" ADD CONSTRAINT "ErpValuePool_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpValueEntry" ADD CONSTRAINT "ErpValueEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpValueEntry" ADD CONSTRAINT "ErpValueEntry_tenantId_poolId_fkey" FOREIGN KEY ("tenantId", "poolId") REFERENCES "ErpValuePool"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpValueEntryLine" ADD CONSTRAINT "ErpValueEntryLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpValueEntryLine" ADD CONSTRAINT "ErpValueEntryLine_tenantId_entryId_fkey" FOREIGN KEY ("tenantId", "entryId") REFERENCES "ErpValueEntry"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCostLayer" ADD CONSTRAINT "ErpCostLayer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostLayer" ADD CONSTRAINT "ErpCostLayer_tenantId_poolId_fkey" FOREIGN KEY ("tenantId", "poolId") REFERENCES "ErpValuePool"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCostLayerMove" ADD CONSTRAINT "ErpCostLayerMove_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostLayerMove" ADD CONSTRAINT "ErpCostLayerMove_tenantId_layerId_fkey" FOREIGN KEY ("tenantId", "layerId") REFERENCES "ErpCostLayer"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCostLayerMove" ADD CONSTRAINT "ErpCostLayerMove_tenantId_entryId_fkey" FOREIGN KEY ("tenantId", "entryId") REFERENCES "ErpValueEntry"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpCostHold" ADD CONSTRAINT "ErpCostHold_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostAdjustment" ADD CONSTRAINT "ErpCostAdjustment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostAdjustmentLine" ADD CONSTRAINT "ErpCostAdjustmentLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpCostAdjustmentLine" ADD CONSTRAINT "ErpCostAdjustmentLine_tenantId_adjustmentId_fkey" FOREIGN KEY ("tenantId", "adjustmentId") REFERENCES "ErpCostAdjustment"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpValueBatch" ADD CONSTRAINT "ErpValueBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStockExport" ADD CONSTRAINT "ErpStockExport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStockExportFile" ADD CONSTRAINT "ErpStockExportFile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStockExportFile" ADD CONSTRAINT "ErpStockExportFile_tenantId_exportId_fkey" FOREIGN KEY ("tenantId", "exportId") REFERENCES "ErpStockExport"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "ErpStockExportPart" ADD CONSTRAINT "ErpStockExportPart_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStockExportPart" ADD CONSTRAINT "ErpStockExportPart_tenantId_exportId_fkey" FOREIGN KEY ("tenantId", "exportId") REFERENCES "ErpStockExport"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpCostClass" ADD CONSTRAINT "ErpCostClass_shape" CHECK ("version" >= 1 AND "code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$');
ALTER TABLE "ErpWarehouseBook" ADD CONSTRAINT "ErpWarehouseBook_shape" CHECK ("startAfterNumber" >= 0 AND "openingCount" >= 0);
ALTER TABLE "ErpCostPolicy" ADD CONSTRAINT "ErpCostPolicy_shape" CHECK (
    "costMethod" IN ('WEIGHTED_AVERAGE', 'FIFO')
    AND "policyStatus" IN ('PREPARED', 'APPROVED', 'REJECTED')
    AND ("policyStatus" = 'PREPARED') = ("decidedByUserId" IS NULL)
    AND ("policyStatus" = 'PREPARED') = ("decidedAt" IS NULL)
    AND "revision" >= 1 AND "version" >= 1 AND "contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpCostPolicy" ADD CONSTRAINT "ErpCostPolicy_two_people" CHECK (
    "approvedAlone" = ("policyStatus" = 'APPROVED' AND "decidedByUserId" IS NOT DISTINCT FROM "preparedByUserId"));
ALTER TABLE "ErpCostingState" ADD CONSTRAINT "ErpCostingState_shape" CHECK (
    "throughMovementNumber" >= 0 AND "lastEntryNo" >= 0 AND "lastBatchNo" >= 0 AND "lastAdjustmentNo" >= 0);
ALTER TABLE "ErpValuePool" ADD CONSTRAINT "ErpValuePool_shape" CHECK (
    "costMethod" IN ('WEIGHTED_AVERAGE', 'FIFO') AND "quantity" >= 0 AND "valueMinor" >= 0 AND "writtenDownMinor" >= 0
    AND ("quantity" > 0 OR ("valueMinor" = 0 AND "writtenDownMinor" = 0)));
ALTER TABLE "ErpValueEntry" ADD CONSTRAINT "ErpValueEntry_shape" CHECK (
    "effect" IN ('OPENING', 'RECEIPT', 'ISSUE', 'CUSTOMER_RETURN', 'SUPPLIER_RETURN', 'TRANSFER_OUT', 'TRANSFER_IN', 'COUNT_GAIN', 'COUNT_LOSS', 'UNDO',
                 'BILL_CLEARING', 'BILL_VARIANCE', 'BILL_UNDONE', 'LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT', 'METHOD_CHANGE')
    AND "entryNo" >= 1 AND "entryDay" >= "occurredDay" AND "late" = ("entryDay" > "occurredDay")
    AND ("movementLineId" IS NULL) = ("movementNumber" IS NULL)
    AND ("movementLineId" IS NOT NULL) = ("effect" IN ('RECEIPT', 'ISSUE', 'CUSTOMER_RETURN', 'SUPPLIER_RETURN', 'TRANSFER_OUT', 'TRANSFER_IN', 'COUNT_GAIN', 'COUNT_LOSS', 'UNDO'))
    AND ("quantityDelta" = 0) = ("movementLineId" IS NULL AND "effect" <> 'OPENING')
    AND ("effect" NOT IN ('BILL_CLEARING', 'BILL_VARIANCE', 'BILL_UNDONE') OR "billMatchLineId" IS NOT NULL)
    AND ("effect" NOT IN ('LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT', 'OPENING') OR "adjustmentLineId" IS NOT NULL)
    AND ("effect" <> 'BILL_UNDONE' OR "undoesEntryId" IS NOT NULL));
ALTER TABLE "ErpValueEntryLine" ADD CONSTRAINT "ErpValueEntryLine_shape" CHECK (
    "accountRole" IN ('INVENTORY', 'TRANSIT', 'RECEIVED', 'COST_OF_SALES', 'GAIN', 'LOSS', 'WRITE_DOWN', 'OTHER')
    AND "amountMinor" <> 0 AND abs("amountMinor") <= 2000000000);
ALTER TABLE "ErpCostLayer" ADD CONSTRAINT "ErpCostLayer_shape" CHECK (
    "layerNo" >= 1 AND "quantity" >= 0 AND "valueMinor" >= 0 AND ("quantity" > 0 OR "valueMinor" = 0));
ALTER TABLE "ErpCostHold" ADD CONSTRAINT "ErpCostHold_shape" CHECK (
    "holdCode" IN ('OPENING_COST', 'COST_UNKNOWN', 'OTHER_CURRENCY', 'SALE_NOT_COSTED', 'TRANSFER_NOT_COSTED', 'BEHIND', 'NO_POLICY', 'NO_OPEN_MONTH', 'VALUE_TOO_LARGE')
    AND "quantity" <> 0
    AND ("movementLineId" IS NULL) = ("movementNumber" = 0)
    AND ("movementLineId" IS NOT NULL OR ("quantity" > 0 AND "holdCode" IN ('OPENING_COST', 'NO_POLICY', 'NO_OPEN_MONTH', 'VALUE_TOO_LARGE'))));
-- One opening quantity an item and a warehouse.
CREATE UNIQUE INDEX "ErpCostHold_one_opening" ON "ErpCostHold"("tenantId", "warehouseId", "itemId") WHERE "movementLineId" IS NULL;
ALTER TABLE "ErpCostAdjustment" ADD CONSTRAINT "ErpCostAdjustment_shape" CHECK (
    "adjustmentKind" IN ('STATED_COST', 'LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT')
    AND "adjustmentStatus" IN ('PREPARED', 'APPROVED', 'REJECTED')
    AND ("adjustmentStatus" = 'PREPARED') = ("decidedByUserId" IS NULL)
    AND ("adjustmentStatus" = 'PREPARED') = ("decidedAt" IS NULL)
    AND ("adjustmentKind" = 'LANDED_COST') = ("shareBasis" IS NOT NULL)
    AND ("shareBasis" IS NULL OR "shareBasis" IN ('VALUE', 'QUANTITY'))
    AND ("adjustmentKind" NOT IN ('LANDED_COST', 'SETTLEMENT') OR "otherAccount" IS NOT NULL)
    AND abs("amountMinor") <= 2000000000 AND "version" >= 1 AND "contentHash" ~ '^[0-9a-f]{64}$'
    AND ("evidenceSha256" IS NULL OR "evidenceSha256" ~ '^[0-9a-f]{64}$'));
ALTER TABLE "ErpCostAdjustment" ADD CONSTRAINT "ErpCostAdjustment_two_people" CHECK (
    "approvedAlone" = ("adjustmentStatus" = 'APPROVED' AND "decidedByUserId" IS NOT DISTINCT FROM "preparedByUserId"));
ALTER TABLE "ErpCostAdjustmentLine" ADD CONSTRAINT "ErpCostAdjustmentLine_shape" CHECK (
    "targetKind" IN ('HOLD', 'RECEIPT', 'POOL', 'ORDER_LINE') AND abs("amountMinor") <= 2000000000);
ALTER TABLE "ErpValueBatch" ADD CONSTRAINT "ErpValueBatch_shape" CHECK (
    "batchStatus" IN ('PREPARED', 'POSTED') AND ("batchStatus" = 'POSTED') = ("postedAt" IS NOT NULL)
    AND ("batchStatus" = 'POSTED' OR "journalId" IS NULL)
    AND ("batchStatus" = 'PREPARED' OR ("journalId" IS NULL) = (jsonb_array_length("totalsJson") = 0))
    AND "attempt" >= 1 AND "entryCount" >= 1 AND "fromEntryNo" >= 1 AND "toEntryNo" >= "fromEntryNo" AND "contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpStockExport" ADD CONSTRAINT "ErpStockExport_shape" CHECK (
    "exportStatus" IN ('BUILDING', 'PREPARED', 'APPROVED', 'REJECTED', 'WITHDRAWN')
    AND "endsOn" >= "startsOn" AND "exportNumber" >= 1 AND "revision" >= 1 AND "version" >= 1
    AND cardinality("warehouseIds") >= 1
    AND ("manifestText" IS NULL) = ("manifestSha256" IS NULL)
    AND ("exportStatus" NOT IN ('PREPARED', 'APPROVED', 'WITHDRAWN') OR "manifestSha256" IS NOT NULL)
    AND ("exportStatus" IN ('APPROVED', 'WITHDRAWN')) = ("approvedByUserId" IS NOT NULL)
    AND ("approvedByUserId" IS NULL) = ("approvedAt" IS NULL)
    AND ("exportStatus" IN ('REJECTED', 'WITHDRAWN')) = ("closedByUserId" IS NOT NULL AND "closedAt" IS NOT NULL AND "closedCode" IS NOT NULL)
    AND ("revision" = 1) = ("seriesId" = "id"));
-- The manifest's hash is the hash of the manifest kept beside it.
ALTER TABLE "ErpStockExport" ADD CONSTRAINT "ErpStockExport_manifest_hash" CHECK (
    "manifestText" IS NULL OR "manifestSha256" = encode(sha256(convert_to("manifestText", 'UTF8')), 'hex'));
ALTER TABLE "ErpStockExport" ADD CONSTRAINT "ErpStockExport_two_people" CHECK (
    "approvedAlone" = COALESCE("approvedByUserId" = "preparedByUserId", false));
-- One export of a series is under way at a time.
CREATE UNIQUE INDEX "ErpStockExport_one_open" ON "ErpStockExport"("tenantId", "seriesId") WHERE "exportStatus" IN ('BUILDING', 'PREPARED');
ALTER TABLE "ErpStockExportFile" ADD CONSTRAINT "ErpStockExportFile_shape" CHECK (
    "fileKind" IN ('stock', 'movements', 'sales', 'purchase-costs', 'prices')
    AND "rowCount" >= 0 AND "byteLength" > 0 AND "contentSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ErpStockExportPart" ADD CONSTRAINT "ErpStockExportPart_shape" CHECK (
    "fileKind" IN ('stock', 'movements', 'sales', 'purchase-costs', 'prices') AND "partNo" >= 1 AND "rowCount" >= 0);

-- ─── One person or two ─────────────────────────────────────────────────────
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCostPolicy" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpCostAdjustment" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpStockExport" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();

-- ─── What never changes ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_costing_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_COST_FIXED: % is written once', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpWarehouseBook" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpValueEntryLine" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpCostLayerMove" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpCostAdjustmentLine" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpStockExportFile" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();
CREATE TRIGGER erp_costing_fixed BEFORE UPDATE ON "ErpStockExportPart" FOR EACH ROW EXECUTE FUNCTION erp_costing_fixed();

-- A policy and an adjustment are prepared, then decided once.
CREATE OR REPLACE FUNCTION erp_costing_decision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY[TG_ARGV[0], 'decidedByUserId', 'decidedAt', 'approvedAlone', 'closedCode', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF to_jsonb(NEW) ->> TG_ARGV[0] <> 'PREPARED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_COST_DECISION: % is prepared before it is decided', TG_TABLE_NAME;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_COST_FIXED: % is never rewritten', TG_TABLE_NAME;
    END IF;
    IF to_jsonb(OLD) ->> TG_ARGV[0] <> 'PREPARED' OR to_jsonb(NEW) ->> TG_ARGV[0] = 'PREPARED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_COST_DECISION: % is decided once', TG_TABLE_NAME;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_costing_decision_guard BEFORE INSERT OR UPDATE ON "ErpCostPolicy" FOR EACH ROW EXECUTE FUNCTION erp_costing_decision_guard('policyStatus');
CREATE TRIGGER erp_costing_decision_guard BEFORE INSERT OR UPDATE ON "ErpCostAdjustment" FOR EACH ROW EXECUTE FUNCTION erp_costing_decision_guard('adjustmentStatus');

-- Lines are written with what they belong to, in its own transaction.
CREATE OR REPLACE FUNCTION erp_costing_same_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent_new boolean;
BEGIN
    IF TG_TABLE_NAME = 'ErpCostAdjustmentLine' THEN
        SELECT a.xmin = pg_current_xact_id()::xid AND a."adjustmentStatus" = 'PREPARED' INTO parent_new
          FROM "ErpCostAdjustment" a WHERE a."id" = NEW."adjustmentId" AND a."tenantId" = NEW."tenantId";
    ELSE
        SELECT e.xmin = pg_current_xact_id()::xid AND e."batchId" IS NULL INTO parent_new
          FROM "ErpValueEntry" e WHERE e."id" = NEW."entryId" AND e."tenantId" = NEW."tenantId";
    END IF;
    IF parent_new IS NOT TRUE THEN
        RAISE EXCEPTION 'ERP_COST_FIXED: % is written with what it belongs to', TG_TABLE_NAME;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_costing_same_write BEFORE INSERT ON "ErpCostAdjustmentLine" FOR EACH ROW EXECUTE FUNCTION erp_costing_same_write();
CREATE TRIGGER erp_costing_same_write BEFORE INSERT ON "ErpValueEntryLine" FOR EACH ROW EXECUTE FUNCTION erp_costing_same_write();

-- ─── Setting up ────────────────────────────────────────────────────────────
-- An item's class is fixed once the item has been valued.
CREATE OR REPLACE FUNCTION erp_item_cost_class_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpValuePool" p WHERE p."tenantId" = NEW."tenantId" AND p."itemId" = NEW."itemId") THEN
        RAISE EXCEPTION 'ERP_COST_ITEM_VALUED: an item keeps its class once it has been valued';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW."itemId" <> OLD."itemId" OR NEW."version" <> OLD."version" + 1) THEN
        RAISE EXCEPTION 'ERP_COST_FIXED: a class assignment moves one version at a time';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_item_cost_class_guard BEFORE INSERT OR UPDATE ON "ErpItemCostClass" FOR EACH ROW EXECUTE FUNCTION erp_item_cost_class_guard();

-- A warehouse joins a euro book after everything recorded so far, with
-- nothing on its way to or from it.
CREATE OR REPLACE FUNCTION erp_warehouse_book_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId")
       OR NOT EXISTS (SELECT 1 FROM "ErpWarehouse" w WHERE w."id" = NEW."warehouseId" AND w."tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_COST_BOOK: a warehouse and its book are of one workspace';
    END IF;
    IF NEW."startAfterNumber" <> (SELECT COALESCE(MAX(m."movementNumber"), 0) FROM "ErpStockMovement" m WHERE m."tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_COST_START: valuing starts after the last movement recorded';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpStockTransfer" t WHERE t."tenantId" = NEW."tenantId" AND t."completedAt" IS NULL
                  AND NEW."warehouseId" IN (t."fromWarehouseId", t."toWarehouseId")) THEN
        RAISE EXCEPTION 'ERP_COST_TRANSFER_OPEN: goods are on their way to or from this warehouse';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_warehouse_book_guard BEFORE INSERT ON "ErpWarehouseBook" FOR EACH ROW EXECUTE FUNCTION erp_warehouse_book_guard();

-- A transfer stays within one company's books.
CREATE OR REPLACE FUNCTION erp_transfer_one_company() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT w."bookId" FROM "ErpWarehouseBook" w WHERE w."tenantId" = NEW."tenantId" AND w."warehouseId" = NEW."fromWarehouseId")
       IS DISTINCT FROM
       (SELECT w."bookId" FROM "ErpWarehouseBook" w WHERE w."tenantId" = NEW."tenantId" AND w."warehouseId" = NEW."toWarehouseId") THEN
        RAISE EXCEPTION 'ERP_TRANSFER_BETWEEN_COMPANIES: the warehouses are not in the same books';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_transfer_one_company BEFORE INSERT ON "ErpStockTransfer" FOR EACH ROW EXECUTE FUNCTION erp_transfer_one_company();

-- ─── Value entries ─────────────────────────────────────────────────────────
-- Numbers and high-water marks only move forward. Entry, batch and adjustment
-- numbers move only with what they number.
CREATE OR REPLACE FUNCTION erp_costing_state_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF (NEW."throughMovementNumber", NEW."lastEntryNo", NEW."lastBatchNo", NEW."lastAdjustmentNo") <> (0, 0, 0, 0) THEN
            RAISE EXCEPTION 'ERP_COST_STATE: costing starts at nothing';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."bookId" <> OLD."bookId" OR NEW."tenantId" <> OLD."tenantId" OR NEW."throughMovementNumber" < OLD."throughMovementNumber"
       OR (pg_trigger_depth() < 2 AND (NEW."lastEntryNo", NEW."lastBatchNo", NEW."lastAdjustmentNo")
                                   IS DISTINCT FROM (OLD."lastEntryNo", OLD."lastBatchNo", OLD."lastAdjustmentNo")) THEN
        RAISE EXCEPTION 'ERP_COST_STATE: costing only moves forward';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_costing_state_guard BEFORE INSERT OR UPDATE ON "ErpCostingState" FOR EACH ROW EXECUTE FUNCTION erp_costing_state_guard();

-- A pool starts empty, in a warehouse of its book, under an approved policy.
-- After that only its entries move it.
CREATE OR REPLACE FUNCTION erp_value_pool_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION 'ERP_COST_DERIVED: a pool is moved by its entries';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."quantity" <> 0 OR NEW."valueMinor" <> 0 OR NEW."writtenDownMinor" <> 0 OR NEW."lastEntryNo" <> 0 OR NEW."layerCount" <> 0 OR NEW."lastEntryDay" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_COST_DERIVED: a pool starts empty';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpWarehouseBook" w WHERE w."tenantId" = NEW."tenantId" AND w."warehouseId" = NEW."warehouseId" AND w."bookId" = NEW."bookId")
       OR NOT EXISTS (SELECT 1 FROM "ErpItem" i WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId")
       OR NOT EXISTS (SELECT 1 FROM "ErpCostPolicy" c WHERE c."tenantId" = NEW."tenantId" AND c."id" = NEW."policyId" AND c."bookId" = NEW."bookId"
                         AND c."policyStatus" = 'APPROVED' AND c."costMethod" = NEW."costMethod") THEN
        RAISE EXCEPTION 'ERP_COST_POOL: a pool is an item in a warehouse of its book under an approved policy';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_value_pool_guard BEFORE INSERT OR UPDATE ON "ErpValuePool" FOR EACH ROW EXECUTE FUNCTION erp_value_pool_guard();

CREATE OR REPLACE FUNCTION erp_value_entry_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moved "ErpValuePool";
    policy "ErpCostPolicy";
    old_policy "ErpCostPolicy";
    down integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."batchId" IS NOT NULL OR NEW."batchId" IS NULL OR (to_jsonb(NEW) - 'batchId') IS DISTINCT FROM (to_jsonb(OLD) - 'batchId') THEN
            RAISE EXCEPTION 'ERP_COST_FIXED: a value entry is written once';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpValueBatch" b WHERE b."id" = NEW."batchId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId"
                          AND b."entryDay" = NEW."entryDay" AND b."batchStatus" = 'PREPARED' AND b.xmin = pg_current_xact_id()::xid
                          AND NEW."entryNo" BETWEEN b."fromEntryNo" AND b."toEntryNo") THEN
            RAISE EXCEPTION 'ERP_COST_BATCH: an entry joins the batch of its day when the batch is made';
        END IF;
        RETURN NEW;
    END IF;
    UPDATE "ErpCostingState" SET "lastEntryNo" = NEW."entryNo", "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "lastEntryNo" = NEW."entryNo" - 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_COST_ENTRY_ORDER: value entries follow one another';
    END IF;
    SELECT * INTO moved FROM "ErpValuePool" WHERE "id" = NEW."poolId" AND "tenantId" = NEW."tenantId" FOR UPDATE;
    IF moved."id" IS NULL OR (moved."bookId", moved."warehouseId", moved."itemId") IS DISTINCT FROM (NEW."bookId", NEW."warehouseId", NEW."itemId") THEN
        RAISE EXCEPTION 'ERP_COST_POOL: an entry is of its own pool';
    END IF;
    IF NEW."batchId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_COST_BATCH: an entry is posted later';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p WHERE p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."status" = 'OPEN' AND p."currency" = 'EUR'
                      AND NEW."entryDay" BETWEEN p."startsOn" AND p."endsOn") THEN
        RAISE EXCEPTION 'ERP_COST_PERIOD: an entry is booked in an open month';
    END IF;
    IF NEW."effect" = 'METHOD_CHANGE' THEN
        SELECT * INTO policy FROM "ErpCostPolicy" WHERE "id" = NEW."policyId" AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "policyStatus" = 'APPROVED';
        SELECT * INTO old_policy FROM "ErpCostPolicy" WHERE "id" = moved."policyId";
        IF policy."id" IS NULL OR policy."inventoryAccount" <> old_policy."inventoryAccount"
           OR NOT (CASE WHEN policy."costClassId" IS NOT DISTINCT FROM old_policy."costClassId"
                        THEN (policy."effectiveFrom", policy."revision") > (old_policy."effectiveFrom", old_policy."revision") ELSE old_policy."costClassId" IS NULL END)
           OR policy."effectiveFrom" > NEW."occurredDay" OR NEW."valueDeltaMinor" <> 0 THEN
            RAISE EXCEPTION 'ERP_COST_POLICY: stock keeps its account when its costing changes';
        END IF;
        moved."policyId" := policy."id";
        moved."costMethod" := policy."costMethod";
    ELSIF NEW."policyId" <> moved."policyId" THEN
        RAISE EXCEPTION 'ERP_COST_POLICY: an entry is under its pool''s policy';
    END IF;
    IF NEW."movementLineId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpCostEvent" c
          JOIN "ErpStockMovementLine" l ON l."id" = c."movementLineId" AND l."tenantId" = c."tenantId"
          JOIN "ErpStockMovement" m ON m."id" = l."movementId" AND m."tenantId" = l."tenantId"
          JOIN "ErpWarehouseBook" w ON w."tenantId" = c."tenantId" AND w."warehouseId" = c."warehouseId"
         WHERE c."tenantId" = NEW."tenantId" AND c."movementLineId" = NEW."movementLineId" AND c."warehouseId" = NEW."warehouseId" AND c."itemId" = NEW."itemId"
           AND c."quantity" = NEW."quantityDelta" AND m."movementNumber" = NEW."movementNumber" AND m."movementNumber" > w."startAfterNumber") THEN
        RAISE EXCEPTION 'ERP_COST_EVENT: an entry values one stock movement line, in full';
    END IF;
    IF NEW."effect" = 'OPENING' AND NOT EXISTS (
        SELECT 1 FROM "ErpCostHold" h JOIN "ErpCostAdjustmentLine" l ON l."tenantId" = h."tenantId" AND l."targetKind" = 'HOLD' AND l."targetId" = h."id"
         WHERE h."tenantId" = NEW."tenantId" AND h."warehouseId" = NEW."warehouseId" AND h."itemId" = NEW."itemId" AND h."movementLineId" IS NULL
           AND h."clearedByEntryId" IS NULL AND h."quantity" = NEW."quantityDelta" AND l."id" = NEW."adjustmentLineId") THEN
        RAISE EXCEPTION 'ERP_COST_OPENING: an opening value is stated for an opening quantity, once';
    END IF;
    IF NEW."adjustmentLineId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpCostAdjustmentLine" l JOIN "ErpCostAdjustment" a ON a."id" = l."adjustmentId" AND a."tenantId" = l."tenantId"
         WHERE l."tenantId" = NEW."tenantId" AND l."id" = NEW."adjustmentLineId" AND a."bookId" = NEW."bookId" AND a."adjustmentStatus" = 'APPROVED') THEN
        RAISE EXCEPTION 'ERP_COST_ADJUSTMENT: a stated cost is approved before it is booked';
    END IF;
    IF moved."quantity" + NEW."quantityDelta" < 0 OR moved."valueMinor"::bigint + NEW."valueDeltaMinor" NOT BETWEEN 0 AND 2000000000
       OR (moved."quantity" + NEW."quantityDelta" = 0 AND moved."valueMinor" + NEW."valueDeltaMinor" <> 0) THEN
        RAISE EXCEPTION 'ERP_COST_NEGATIVE: stock is worth nothing when there is none, and never less than nothing';
    END IF;
    down := moved."writtenDownMinor" + NEW."writtenDownDelta";
    NEW."quantityAfter" := moved."quantity" + NEW."quantityDelta";
    NEW."valueAfterMinor" := moved."valueMinor" + NEW."valueDeltaMinor";
    UPDATE "ErpValuePool" SET
        "policyId" = moved."policyId", "costMethod" = moved."costMethod",
        "quantity" = NEW."quantityAfter", "valueMinor" = NEW."valueAfterMinor", "writtenDownMinor" = down,
        "lastEntryNo" = NEW."entryNo", "lastEntryDay" = GREATEST(COALESCE(moved."lastEntryDay", NEW."entryDay"), NEW."entryDay")
     WHERE "id" = moved."id";
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_value_entry_apply BEFORE INSERT OR UPDATE ON "ErpValueEntry" FOR EACH ROW EXECUTE FUNCTION erp_value_entry_apply();

-- A layer starts empty; its moves fill and empty it.
CREATE OR REPLACE FUNCTION erp_cost_layer_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION 'ERP_COST_DERIVED: a layer is moved by its entries';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."quantity" <> 0 OR NEW."valueMinor" <> 0 THEN
        RAISE EXCEPTION 'ERP_COST_DERIVED: a layer starts empty';
    END IF;
    UPDATE "ErpValuePool" SET "layerCount" = NEW."layerNo" WHERE "id" = NEW."poolId" AND "tenantId" = NEW."tenantId" AND "layerCount" = NEW."layerNo" - 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_COST_LAYER: layers follow one another';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cost_layer_guard BEFORE INSERT OR UPDATE ON "ErpCostLayer" FOR EACH ROW EXECUTE FUNCTION erp_cost_layer_guard();

CREATE OR REPLACE FUNCTION erp_cost_layer_move_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpValueEntry" e JOIN "ErpCostLayer" y ON y."tenantId" = e."tenantId" AND y."poolId" = e."poolId"
                    WHERE e."id" = NEW."entryId" AND e."tenantId" = NEW."tenantId" AND y."id" = NEW."layerId"
                      AND e.xmin = pg_current_xact_id()::xid AND e."batchId" IS NULL) THEN
        RAISE EXCEPTION 'ERP_COST_LAYER: an entry moves the layers of its own pool, when it is written';
    END IF;
    UPDATE "ErpCostLayer" SET "quantity" = "quantity" + NEW."quantityDelta", "valueMinor" = "valueMinor" + NEW."valueDeltaMinor"
     WHERE "id" = NEW."layerId" AND "tenantId" = NEW."tenantId";
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cost_layer_move_apply BEFORE INSERT ON "ErpCostLayerMove" FOR EACH ROW EXECUTE FUNCTION erp_cost_layer_move_apply();

-- At commit: an entry's accounts sum to zero, its stock line is the pool's
-- change, and first-in-first-out layers hold exactly what the pool holds.
CREATE OR REPLACE FUNCTION erp_value_entry_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    total bigint;
    stock bigint;
    moved_quantity numeric;
    moved_value bigint;
    held "ErpValuePool";
BEGIN
    SELECT COALESCE(SUM(l."amountMinor"), 0), COALESCE(SUM(l."amountMinor") FILTER (WHERE l."accountRole" = 'INVENTORY'), 0)
      INTO total, stock FROM "ErpValueEntryLine" l WHERE l."tenantId" = NEW."tenantId" AND l."entryId" = NEW."id";
    IF total <> 0 OR stock <> NEW."valueDeltaMinor" THEN
        RAISE EXCEPTION 'ERP_COST_UNBALANCED: an entry balances and moves stock by its own value';
    END IF;
    SELECT * INTO held FROM "ErpValuePool" WHERE "id" = NEW."poolId" AND "tenantId" = NEW."tenantId";
    IF NEW."effect" = 'METHOD_CHANGE' THEN
        SELECT COALESCE(SUM(y."quantity"), 0), COALESCE(SUM(y."valueMinor"), 0) INTO moved_quantity, moved_value
          FROM "ErpCostLayer" y WHERE y."tenantId" = NEW."tenantId" AND y."poolId" = NEW."poolId" AND y."quantity" > 0;
        IF (held."costMethod" = 'FIFO' AND (moved_quantity, moved_value) IS DISTINCT FROM (held."quantity", held."valueMinor"::bigint))
           OR (held."costMethod" <> 'FIFO' AND moved_quantity <> 0) THEN
            RAISE EXCEPTION 'ERP_COST_LAYERS: layers hold what the pool holds';
        END IF;
    ELSE
        SELECT SUM(v."quantityDelta"), SUM(v."valueDeltaMinor") INTO moved_quantity, moved_value
          FROM "ErpCostLayerMove" v WHERE v."tenantId" = NEW."tenantId" AND v."entryId" = NEW."id";
        IF (SELECT c."costMethod" FROM "ErpCostPolicy" c WHERE c."id" = NEW."policyId") = 'FIFO' THEN
            IF (COALESCE(moved_quantity, 0), COALESCE(moved_value, 0)) IS DISTINCT FROM (NEW."quantityDelta", NEW."valueDeltaMinor"::bigint) THEN
                RAISE EXCEPTION 'ERP_COST_LAYERS: an entry moves its layers by its own quantity and value';
            END IF;
        ELSIF moved_quantity IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_COST_LAYERS: an average has no layers';
        END IF;
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER erp_value_entry_complete AFTER INSERT ON "ErpValueEntry" DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION erp_value_entry_complete();

-- ─── Holds, adjustments, batches ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_cost_hold_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."clearedByEntryId" IS NOT NULL OR NEW."statedLineId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_COST_HOLD: a hold waits first';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."clearedByEntryId" IS NOT NULL
       OR (to_jsonb(NEW) - ARRAY['holdCode','statedLineId','clearedByEntryId']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['holdCode','statedLineId','clearedByEntryId'])
       OR (OLD."statedLineId" IS NOT NULL AND NEW."statedLineId" IS DISTINCT FROM OLD."statedLineId") THEN
        RAISE EXCEPTION 'ERP_COST_FIXED: what waits is not rewritten';
    END IF;
    IF NEW."statedLineId" IS DISTINCT FROM OLD."statedLineId" AND NOT EXISTS (
        SELECT 1 FROM "ErpCostAdjustmentLine" l JOIN "ErpCostAdjustment" a ON a."id" = l."adjustmentId" AND a."tenantId" = l."tenantId"
         WHERE l."tenantId" = NEW."tenantId" AND l."id" = NEW."statedLineId" AND l."targetKind" = 'HOLD' AND l."targetId" = NEW."id"
           AND a."adjustmentKind" = 'STATED_COST' AND a."adjustmentStatus" = 'APPROVED') THEN
        RAISE EXCEPTION 'ERP_COST_ADJUSTMENT: a stated cost is approved before it is used';
    END IF;
    IF NEW."clearedByEntryId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpValueEntry" e WHERE e."tenantId" = NEW."tenantId" AND e."id" = NEW."clearedByEntryId" AND e."warehouseId" = NEW."warehouseId" AND e."itemId" = NEW."itemId"
           AND e."quantityDelta" = NEW."quantity" AND e."movementLineId" IS NOT DISTINCT FROM NEW."movementLineId"
           AND (NEW."movementLineId" IS NOT NULL OR e."effect" = 'OPENING')) THEN
        RAISE EXCEPTION 'ERP_COST_HOLD: a hold ends with the entry that values it';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cost_hold_guard BEFORE INSERT OR UPDATE ON "ErpCostHold" FOR EACH ROW EXECUTE FUNCTION erp_cost_hold_guard();

CREATE OR REPLACE FUNCTION erp_cost_adjustment_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE "ErpCostingState" SET "lastAdjustmentNo" = NEW."adjustmentNo", "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "lastAdjustmentNo" = NEW."adjustmentNo" - 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_COST_STATE: adjustments follow one another';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cost_adjustment_number BEFORE INSERT ON "ErpCostAdjustment" FOR EACH ROW EXECUTE FUNCTION erp_cost_adjustment_number();

CREATE OR REPLACE FUNCTION erp_value_batch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."batchStatus" <> 'PREPARED' OR NEW."attempt" <> 1 THEN
            RAISE EXCEPTION 'ERP_COST_BATCH: a batch is prepared before it is posted';
        END IF;
        UPDATE "ErpCostingState" SET "lastBatchNo" = NEW."batchNo", "updatedAt" = CURRENT_TIMESTAMP
         WHERE "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId" AND "lastBatchNo" = NEW."batchNo" - 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_COST_STATE: batches follow one another';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."batchStatus" = 'POSTED' OR (to_jsonb(NEW) - ARRAY['attempt','batchStatus','journalId','postedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['attempt','batchStatus','journalId','postedAt']) THEN
        RAISE EXCEPTION 'ERP_COST_FIXED: a batch is posted as it was made';
    END IF;
    IF NEW."batchStatus" = 'PREPARED' THEN
        IF NEW."attempt" <> OLD."attempt" + 1 THEN
            RAISE EXCEPTION 'ERP_COST_BATCH: a batch is tried again one attempt at a time';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."attempt" <> OLD."attempt" OR (NEW."journalId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpSourceEvent" s JOIN "ErpJournal" j ON j."id" = s."journalId" AND j."tenantId" = s."tenantId"
         WHERE s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId" AND s."journalId" = NEW."journalId" AND s."sourceSystem" = 'ERP_STOCK_COST'
           AND s."sourceId" = NEW."id" AND j."status" = 'POSTED' AND j."entryDate" = NEW."entryDay")) THEN
        RAISE EXCEPTION 'ERP_COST_BATCH: a batch is posted by its own journal';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_value_batch_guard BEFORE INSERT OR UPDATE ON "ErpValueBatch" FOR EACH ROW EXECUTE FUNCTION erp_value_batch_guard();

CREATE OR REPLACE FUNCTION erp_value_batch_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."entryCount" <> (SELECT COUNT(*) FROM "ErpValueEntry" e WHERE e."tenantId" = NEW."tenantId" AND e."batchId" = NEW."id") THEN
        RAISE EXCEPTION 'ERP_COST_BATCH: a batch counts its entries';
    END IF;
    -- The batch's entries are read first, then each one's own lines. All of it was written a moment ago, so the planner
    -- still takes it for almost nothing, and a plain join may read the whole workspace again for every entry.
    IF NEW."totalsJson" IS DISTINCT FROM COALESCE((
        WITH mine AS MATERIALIZED (SELECT e."id" FROM "ErpValueEntry" e WHERE e."tenantId" = NEW."tenantId" AND e."batchId" = NEW."id")
        SELECT jsonb_agg(jsonb_build_object('accountCode', t.code, 'amountMinor', t.amount) ORDER BY t.code COLLATE "C") FROM (
            SELECT l."accountCode" AS code, SUM(l."amountMinor") AS amount FROM mine CROSS JOIN LATERAL (
                SELECT x."accountCode", x."amountMinor" FROM "ErpValueEntryLine" x WHERE x."tenantId" = NEW."tenantId" AND x."entryId" = mine."id" OFFSET 0) l
             GROUP BY l."accountCode" HAVING SUM(l."amountMinor") <> 0) t), '[]'::jsonb) THEN
        RAISE EXCEPTION 'ERP_COST_BATCH: a batch is the sum of its entries';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER erp_value_batch_complete AFTER INSERT ON "ErpValueBatch" DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION erp_value_batch_complete();

-- ─── The ledger and the month ──────────────────────────────────────────────
-- What stock posted is corrected in stock.
CREATE OR REPLACE FUNCTION erp_stock_journal_kept() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpSourceEvent" s WHERE s."tenantId" = NEW."tenantId" AND s."journalId" = NEW."reversesJournalId" AND s."sourceSystem" = 'ERP_STOCK_COST') THEN
        RAISE EXCEPTION 'ERP_JOURNAL_KEPT_BY_STOCK: what stock posted is corrected in stock';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_stock_journal_kept BEFORE INSERT ON "ErpJournal" FOR EACH ROW WHEN (NEW."reversesJournalId" IS NOT NULL) EXECUTE FUNCTION erp_stock_journal_kept();

-- A month closes when the stock moved in it is valued and posted. A trigger
-- of its own: other phases replace the function that says which months need a
-- close.
CREATE OR REPLACE FUNCTION erp_period_stock_costed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    zone text;
    through integer;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpWarehouseBook" w WHERE w."tenantId" = NEW."tenantId" AND w."bookId" = NEW."bookId") THEN
        RETURN NEW;
    END IF;
    SELECT b."timeZone" INTO zone FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId";
    SELECT s."throughMovementNumber" INTO through FROM "ErpCostingState" s WHERE s."tenantId" = NEW."tenantId" AND s."bookId" = NEW."bookId";
    IF EXISTS (SELECT 1 FROM "ErpCostHold" h WHERE h."tenantId" = NEW."tenantId" AND h."bookId" = NEW."bookId" AND h."clearedByEntryId" IS NULL AND h."occurredDay" <= NEW."endsOn")
       OR EXISTS (SELECT 1 FROM "ErpStockMovement" m JOIN "ErpWarehouseBook" w ON w."tenantId" = m."tenantId" AND w."warehouseId" = m."warehouseId" AND w."bookId" = NEW."bookId"
                   WHERE m."tenantId" = NEW."tenantId" AND m."movementNumber" > GREATEST(COALESCE(through, 0), w."startAfterNumber")
                     AND (m."occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE zone)::date <= NEW."endsOn"
                     AND EXISTS (SELECT 1 FROM "ErpStockMovementLine" l JOIN "ErpCostEvent" c ON c."tenantId" = l."tenantId" AND c."movementLineId" = l."id"
                                  WHERE l."tenantId" = m."tenantId" AND l."movementId" = m."id"))
       OR EXISTS (SELECT 1 FROM "ErpValueEntry" e LEFT JOIN "ErpValueBatch" b ON b."id" = e."batchId" AND b."tenantId" = e."tenantId"
                   WHERE e."tenantId" = NEW."tenantId" AND e."bookId" = NEW."bookId" AND e."entryDay" <= NEW."endsOn" AND b."batchStatus" IS DISTINCT FROM 'POSTED') THEN
        RAISE EXCEPTION 'ERP_STOCK_NOT_COSTED: this month has stock that is not valued or not posted';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_period_stock_costed BEFORE UPDATE ON "ErpFiscalPeriod" FOR EACH ROW WHEN (OLD."status" = 'OPEN' AND NEW."status" <> 'OPEN') EXECUTE FUNCTION erp_period_stock_costed();

-- ─── Exports ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_stock_export_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[];
    before_it "ErpStockExport";
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."exportStatus" <> 'BUILDING' OR NEW."manifestText" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_EXPORT_STEP: an export is built first';
        END IF;
        IF NEW."revision" > 1 THEN
            SELECT * INTO before_it FROM "ErpStockExport" WHERE "tenantId" = NEW."tenantId" AND "seriesId" = NEW."seriesId" AND "revision" = NEW."revision" - 1;
            IF before_it."id" IS NULL OR (before_it."bookId", before_it."startsOn", before_it."endsOn", before_it."warehouseIds")
                   IS DISTINCT FROM (NEW."bookId", NEW."startsOn", NEW."endsOn", NEW."warehouseIds") OR NEW."throughEntryNo" < before_it."throughEntryNo" THEN
                RAISE EXCEPTION 'ERP_EXPORT_REVISION: a revision covers what the one before it covered';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    moving := CASE
        WHEN OLD."exportStatus" = 'BUILDING' AND NEW."exportStatus" = 'BUILDING' THEN ARRAY['progressJson','version']
        WHEN OLD."exportStatus" = 'BUILDING' AND NEW."exportStatus" = 'PREPARED' THEN ARRAY['progressJson','manifestText','manifestSha256','changesJson','exportStatus','version']
        WHEN OLD."exportStatus" = 'PREPARED' AND NEW."exportStatus" = 'APPROVED' THEN ARRAY['approvedByUserId','approvedAt','approvedAlone','exportStatus','version']
        WHEN OLD."exportStatus" IN ('BUILDING','PREPARED') AND NEW."exportStatus" = 'REJECTED' THEN ARRAY['closedByUserId','closedAt','closedCode','exportStatus','version']
        WHEN OLD."exportStatus" = 'APPROVED' AND NEW."exportStatus" = 'WITHDRAWN' THEN ARRAY['closedByUserId','closedAt','closedCode','exportStatus','version']
        ELSE NULL END;
    IF moving IS NULL OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_EXPORT_STEP: an export is built, approved, then at most withdrawn';
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_EXPORT_FIXED: an export is never changed';
    END IF;
    IF NEW."exportStatus" = 'PREPARED' AND (SELECT COUNT(*) FROM "ErpStockExportFile" f WHERE f."tenantId" = NEW."tenantId" AND f."exportId" = NEW."id"
                                               AND position(f."contentSha256" IN NEW."manifestText") > 0) <> 5 THEN
        RAISE EXCEPTION 'ERP_EXPORT_INCOMPLETE: a manifest names five whole files';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_stock_export_guard BEFORE INSERT OR UPDATE ON "ErpStockExport" FOR EACH ROW EXECUTE FUNCTION erp_stock_export_guard();

CREATE OR REPLACE FUNCTION erp_stock_export_building() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "ErpStockExport" x WHERE x."id" = NEW."exportId" AND x."tenantId" = NEW."tenantId" AND x."exportStatus" = 'BUILDING') THEN
        RAISE EXCEPTION 'ERP_EXPORT_FIXED: files are added while an export is built';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_stock_export_building BEFORE INSERT ON "ErpStockExportFile" FOR EACH ROW EXECUTE FUNCTION erp_stock_export_building();
CREATE TRIGGER erp_stock_export_building BEFORE INSERT ON "ErpStockExportPart" FOR EACH ROW EXECUTE FUNCTION erp_stock_export_building();

-- ─── Privileges ────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpCostClass", "ErpItemCostClass", "ErpWarehouseBook", "ErpCostPolicy", "ErpCostingState", "ErpValuePool", "ErpValueEntry", "ErpValueEntryLine", "ErpCostLayer", "ErpCostLayerMove", "ErpCostHold", "ErpCostAdjustment", "ErpCostAdjustmentLine", "ErpValueBatch", "ErpStockExport", "ErpStockExportFile", "ErpStockExportPart" TO app_user;
        REVOKE DELETE ON "ErpCostClass", "ErpItemCostClass", "ErpWarehouseBook", "ErpCostPolicy", "ErpCostingState", "ErpValuePool", "ErpValueEntry", "ErpValueEntryLine", "ErpCostLayer", "ErpCostLayerMove", "ErpCostHold", "ErpCostAdjustment", "ErpCostAdjustmentLine", "ErpValueBatch", "ErpStockExport", "ErpStockExportFile", "ErpStockExportPart" FROM app_user;
        -- The pieces of an export being built go when its files are whole.
        GRANT DELETE ON "ErpStockExportPart" TO app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpCostClass', 'ErpItemCostClass', 'ErpWarehouseBook', 'ErpCostPolicy', 'ErpCostingState', 'ErpValuePool', 'ErpValueEntry', 'ErpValueEntryLine', 'ErpCostLayer', 'ErpCostLayerMove', 'ErpCostHold', 'ErpCostAdjustment', 'ErpCostAdjustmentLine', 'ErpValueBatch', 'ErpStockExport', 'ErpStockExportFile', 'ErpStockExportPart']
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
