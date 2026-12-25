-- Inflect Business P25.2b: transfers between warehouses, missing units, and a
-- warehouse's freeze.
--
-- A transfer leaves one warehouse in one TRANSFER_OUT and arrives in one or
-- more TRANSFER_INs. What was sent and has not arrived is in transit: in no
-- warehouse's balance, and still in the journal. Units that never arrive are
-- an exception, which one person reports and which is resolved once: found,
-- returned to the source, or written off by a second person.
--
-- The line trigger below moves `received`, the status and the version. The
-- journal's own guards are unchanged; `erp_stock_authority_guard` is replaced
-- whole, with one part of it different: a hand-back now reads the transfers.

-- CreateEnum
CREATE TYPE "ErpStockTransferStatus" AS ENUM ('IN_TRANSIT', 'PARTIALLY_RECEIVED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ErpStockExceptionKind" AS ENUM ('TRANSFER_MISSING');

-- CreateEnum
CREATE TYPE "ErpStockExceptionState" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ErpStockExceptionResolution" AS ENUM ('FOUND', 'RETURNED_TO_SOURCE', 'WRITTEN_OFF');

-- AlterTable
ALTER TABLE "ErpWarehouse" ADD COLUMN     "lastUnfrozenAt" TIMESTAMP(3),
ADD COLUMN     "lastUnfrozenByUserId" TEXT;

-- CreateTable
CREATE TABLE "ErpStockTransfer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "transferNumber" INTEGER NOT NULL,
    "fromWarehouseId" TEXT NOT NULL,
    "fromWarehouseCode" TEXT NOT NULL,
    "toWarehouseId" TEXT NOT NULL,
    "toWarehouseCode" TEXT NOT NULL,
    "status" "ErpStockTransferStatus" NOT NULL DEFAULT 'IN_TRANSIT',
    "dispatchMovementId" TEXT NOT NULL,
    "documentRef" TEXT,
    "dispatchedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "lineCount" INTEGER NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpStockTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockTransferLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "lotId" TEXT,
    "lotCode" TEXT,
    "expiryDay" DATE,
    "serialId" TEXT,
    "serialCode" TEXT,
    "unitCode" TEXT NOT NULL,
    "sent" DECIMAL(20,6) NOT NULL,
    "received" DECIMAL(20,6) NOT NULL DEFAULT 0,

    CONSTRAINT "ErpStockTransferLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockException" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "exceptionNumber" INTEGER NOT NULL,
    "kind" "ErpStockExceptionKind" NOT NULL,
    "transferId" TEXT NOT NULL,
    "transferLineId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "lotCode" TEXT,
    "serialCode" TEXT,
    "unitCode" TEXT NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "state" "ErpStockExceptionState" NOT NULL DEFAULT 'OPEN',
    "outcome" "ErpStockExceptionResolution",
    "reportedByUserId" TEXT NOT NULL,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "movementId" TEXT,
    "correctionId" TEXT,
    "taskId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpStockException_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpStockTransfer_tenantId_fromWarehouseId_status_idx" ON "ErpStockTransfer"("tenantId", "fromWarehouseId", "status");

-- CreateIndex
CREATE INDEX "ErpStockTransfer_tenantId_toWarehouseId_status_idx" ON "ErpStockTransfer"("tenantId", "toWarehouseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockTransfer_tenantId_id_key" ON "ErpStockTransfer"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockTransfer_tenantId_transferNumber_key" ON "ErpStockTransfer"("tenantId", "transferNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockTransfer_tenantId_dispatchMovementId_key" ON "ErpStockTransfer"("tenantId", "dispatchMovementId");

-- CreateIndex
CREATE INDEX "ErpStockTransferLine_tenantId_itemId_idx" ON "ErpStockTransferLine"("tenantId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockTransferLine_tenantId_id_key" ON "ErpStockTransferLine"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockTransferLine_tenantId_transferId_lineNo_key" ON "ErpStockTransferLine"("tenantId", "transferId", "lineNo");

-- CreateIndex
CREATE INDEX "ErpStockException_tenantId_transferId_idx" ON "ErpStockException"("tenantId", "transferId");

-- CreateIndex
CREATE INDEX "ErpStockException_tenantId_transferLineId_idx" ON "ErpStockException"("tenantId", "transferLineId");

-- CreateIndex
CREATE INDEX "ErpStockException_tenantId_warehouseId_state_idx" ON "ErpStockException"("tenantId", "warehouseId", "state");

-- CreateIndex
CREATE INDEX "ErpStockException_tenantId_state_exceptionNumber_idx" ON "ErpStockException"("tenantId", "state", "exceptionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockException_tenantId_id_key" ON "ErpStockException"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockException_tenantId_exceptionNumber_key" ON "ErpStockException"("tenantId", "exceptionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockException_tenantId_commandId_key" ON "ErpStockException"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockException_tenantId_movementId_key" ON "ErpStockException"("tenantId", "movementId");

-- AddForeignKey
ALTER TABLE "ErpStockTransfer" ADD CONSTRAINT "ErpStockTransfer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockTransferLine" ADD CONSTRAINT "ErpStockTransferLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockTransferLine" ADD CONSTRAINT "ErpStockTransferLine_tenantId_transferId_fkey" FOREIGN KEY ("tenantId", "transferId") REFERENCES "ErpStockTransfer"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockException" ADD CONSTRAINT "ErpStockException_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockException" ADD CONSTRAINT "ErpStockException_tenantId_transferId_fkey" FOREIGN KEY ("tenantId", "transferId") REFERENCES "ErpStockTransfer"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockException" ADD CONSTRAINT "ErpStockException_tenantId_transferLineId_fkey" FOREIGN KEY ("tenantId", "transferLineId") REFERENCES "ErpStockTransferLine"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpWarehouse" ADD CONSTRAINT "ErpWarehouse_unfrozen_shape"
    CHECK (("lastUnfrozenAt" IS NULL) = ("lastUnfrozenByUserId" IS NULL));

ALTER TABLE "ErpStockTransfer" ADD CONSTRAINT "ErpStockTransfer_shape"
    CHECK ("transferNumber" >= 1 AND "version" >= 1
       AND "lineCount" BETWEEN 1 AND 1000
       AND "fromWarehouseId" <> "toWarehouseId"
       AND ("documentRef" IS NULL OR char_length("documentRef") BETWEEN 1 AND 100)
       AND (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL)));

ALTER TABLE "ErpStockTransferLine" ADD CONSTRAINT "ErpStockTransferLine_shape"
    CHECK ("lineNo" >= 1
       AND "sent" > 0 AND "received" >= 0 AND "received" <= "sent"
       AND ("lotId" IS NULL OR "serialId" IS NULL)
       AND (("lotId" IS NULL) = ("lotCode" IS NULL))
       AND ("expiryDay" IS NULL OR "lotId" IS NOT NULL)
       AND (("serialId" IS NULL) = ("serialCode" IS NULL))
       AND ("serialId" IS NULL OR "sent" = 1));

ALTER TABLE "ErpStockException" ADD CONSTRAINT "ErpStockException_shape"
    CHECK ("exceptionNumber" >= 1 AND "version" >= 1 AND "quantity" > 0
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND (("state" = 'OPEN' AND "outcome" IS NULL AND "resolvedByUserId" IS NULL AND "resolvedAt" IS NULL
                AND "movementId" IS NULL AND "correctionId" IS NULL)
         OR ("state" = 'RESOLVED' AND "outcome" IS NOT NULL AND "resolvedByUserId" IS NOT NULL AND "resolvedAt" IS NOT NULL
                AND "movementId" IS NOT NULL
                AND ("outcome" = 'WRITTEN_OFF') = ("correctionId" IS NOT NULL)
                -- A write-off is not the reporter's to make.
                AND ("outcome" <> 'WRITTEN_OFF' OR "resolvedByUserId" <> "reportedByUserId"))));

-- ─── A transfer: two ERP warehouses, and only the journal moves it ─────────
CREATE OR REPLACE FUNCTION erp_stock_transfer_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    w RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION 'ERP_STOCK_DERIVED: a transfer is moved by the stock journal';
        END IF;
        IF (to_jsonb(NEW) - 'status' - 'completedAt' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'completedAt' - 'version')
           OR NEW."version" <> OLD."version" + 1 OR OLD."status" = 'COMPLETED' OR NEW."status" = 'IN_TRANSIT' THEN
            RAISE EXCEPTION 'ERP_STOCK_FIXED: a transfer keeps what was sent';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."status" <> 'IN_TRANSIT' OR NEW."version" <> 1 OR NEW."completedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer begins in transit';
    END IF;
    -- A hand-back, a freeze and an archive of either warehouse wait here, or
    -- this waits for them and reads what they wrote.
    FOR w IN SELECT "id", "warehouseCode", "status"::text AS status FROM "ErpWarehouse"
              WHERE "tenantId" = NEW."tenantId" AND "id" IN (NEW."fromWarehouseId", NEW."toWarehouseId")
              ORDER BY "id" FOR SHARE
    LOOP
        IF w.status = 'ARCHIVED' THEN
            RAISE EXCEPTION 'ERP_WAREHOUSE_ARCHIVED: nothing moves in an archived warehouse';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpStockAuthority" a
                        WHERE a."tenantId" = NEW."tenantId" AND a."warehouseId" = w."id" AND a."validTo" IS NULL AND a."writer" = 'ERP') THEN
            RAISE EXCEPTION 'ERP_STOCK_WRITER_EXTERNAL: ERP writes both warehouses of a transfer';
        END IF;
        IF w."id" = NEW."fromWarehouseId" THEN
            NEW."fromWarehouseCode" := w."warehouseCode";
        ELSE
            NEW."toWarehouseCode" := w."warehouseCode";
        END IF;
    END LOOP;
    IF (SELECT count(*) FROM "ErpWarehouse"
         WHERE "tenantId" = NEW."tenantId" AND "id" IN (NEW."fromWarehouseId", NEW."toWarehouseId")) <> 2 THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer is between two warehouses of the workspace';
    END IF;
    IF NEW."transferNumber" <> (SELECT coalesce(max("transferNumber"), 0) + 1 FROM "ErpStockTransfer" WHERE "tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_STOCK_NUMBER: transfer numbers have no gap';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_transfer_guard ON "ErpStockTransfer";
CREATE TRIGGER erp_stock_transfer_guard BEFORE INSERT OR UPDATE ON "ErpStockTransfer"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_transfer_guard();

CREATE OR REPLACE FUNCTION erp_stock_transfer_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    lot RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION 'ERP_STOCK_DERIVED: what arrived is written by the stock journal';
        END IF;
        IF (to_jsonb(NEW) - 'received') IS DISTINCT FROM (to_jsonb(OLD) - 'received') OR NEW."received" <= OLD."received" THEN
            RAISE EXCEPTION 'ERP_STOCK_FIXED: a transfer line keeps what was sent';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."received" <> 0 THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer line begins with nothing received';
    END IF;
    IF NEW."lineNo" > (SELECT "lineCount" FROM "ErpStockTransfer" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."transferId") THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer names how many lines it has';
    END IF;
    SELECT "sku" INTO NEW."itemSku" FROM "ErpItem" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."itemId";
    IF NEW."lotId" IS NOT NULL THEN
        SELECT "lotCode", "expiryDay" INTO lot FROM "ErpStockLot"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."lotId" AND "itemId" = NEW."itemId";
        NEW."lotCode" := lot."lotCode";
        NEW."expiryDay" := lot."expiryDay";
    ELSE
        NEW."lotCode" := NULL;
        NEW."expiryDay" := NULL;
    END IF;
    IF NEW."serialId" IS NOT NULL THEN
        SELECT "serialCode" INTO NEW."serialCode" FROM "ErpStockSerial"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."serialId" AND "itemId" = NEW."itemId";
    ELSE
        NEW."serialCode" := NULL;
    END IF;
    IF NEW."itemSku" IS NULL OR (NEW."lotId" IS NOT NULL AND NEW."lotCode" IS NULL) OR (NEW."serialId" IS NOT NULL AND NEW."serialCode" IS NULL) THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer line names an item of the workspace, and its lot or serial';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_transfer_line_guard ON "ErpStockTransferLine";
CREATE TRIGGER erp_stock_transfer_line_guard BEFORE INSERT OR UPDATE ON "ErpStockTransferLine"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_transfer_line_guard();

-- What the transfer says was sent is what its one TRANSFER_OUT took out.
CREATE OR REPLACE FUNCTION erp_stock_transfer_sent() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT count(*) FROM "ErpStockTransferLine" WHERE "tenantId" = NEW."tenantId" AND "transferId" = NEW."id") <> NEW."lineCount"
       OR EXISTS (
        SELECT 1 FROM "ErpStockTransferLine" l
         WHERE l."tenantId" = NEW."tenantId" AND l."transferId" = NEW."id"
           AND l."sent" IS DISTINCT FROM (
                SELECT -sum(j."onHandDelta") FROM "ErpStockMovementLine" j
                 WHERE j."tenantId" = l."tenantId" AND j."movementId" = NEW."dispatchMovementId" AND j."sourceLineId" = l."id")) THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: a transfer sends what its dispatch took out';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_transfer_sent ON "ErpStockTransfer";
CREATE CONSTRAINT TRIGGER erp_stock_transfer_sent AFTER INSERT ON "ErpStockTransfer"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_stock_transfer_sent();

-- ─── A TRANSFER line of the journal, against its transfer ──────────────────
CREATE OR REPLACE FUNCTION erp_stock_transfer_move() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m RECORD;
    t RECORD;
    l RECORD;
    x RECORD;
    missing numeric;
BEGIN
    SELECT * INTO m FROM "ErpStockMovement" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId";
    -- One receipt of a transfer at a time: the reads below see the last one.
    SELECT * INTO t FROM "ErpStockTransfer" WHERE "tenantId" = NEW."tenantId" AND "id" = m."sourceId" FOR UPDATE;
    IF t."id" IS NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer movement names its transfer';
    END IF;
    SELECT * INTO l FROM "ErpStockTransferLine"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."sourceLineId" AND "transferId" = t."id" FOR UPDATE;
    IF l."id" IS NULL OR (l."itemId", l."lotId", l."serialId") IS DISTINCT FROM (NEW."itemId", NEW."lotId", NEW."serialId")
       OR NEW."reservedDelta" <> 0 THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: what moves is what the transfer line names';
    END IF;

    IF NEW."kind" = 'TRANSFER_OUT' THEN
        IF m."id" <> t."dispatchMovementId" OR m."warehouseId" <> t."fromWarehouseId" OR m."occurredAt" <> t."dispatchedAt" THEN
            RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer is dispatched once, from its source';
        END IF;
        RETURN NULL;
    END IF;

    IF m."occurredAt" < t."dispatchedAt" THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_BEFORE_DISPATCH: nothing arrives before it was sent';
    END IF;
    SELECT * INTO x FROM "ErpStockException" WHERE "tenantId" = NEW."tenantId" AND "movementId" = m."id";
    IF x."id" IS NOT NULL THEN
        -- A resolution moves exactly the missing units, once.
        IF x."transferLineId" <> l."id" OR x."quantity" <> NEW."onHandDelta" OR m."lineCount" <> 1
           OR m."warehouseId" <> (CASE WHEN x."outcome" = 'RETURNED_TO_SOURCE' THEN t."fromWarehouseId" ELSE t."toWarehouseId" END) THEN
            RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a resolution moves the units that were missing';
        END IF;
    ELSIF m."warehouseId" <> t."toWarehouseId" THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_INVALID: a transfer arrives where it was sent';
    END IF;
    SELECT coalesce(sum("quantity"), 0) INTO missing FROM "ErpStockException"
     WHERE "tenantId" = NEW."tenantId" AND "transferLineId" = l."id" AND "state" = 'OPEN';
    IF l."received" + NEW."onHandDelta" > l."sent" - missing THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_EXCEEDED: no more arrives than is still on its way';
    END IF;
    UPDATE "ErpStockTransferLine" SET "received" = "received" + NEW."onHandDelta"
     WHERE "tenantId" = NEW."tenantId" AND "id" = l."id";
    IF EXISTS (SELECT 1 FROM "ErpStockTransferLine" WHERE "tenantId" = NEW."tenantId" AND "transferId" = t."id" AND "received" < "sent") THEN
        UPDATE "ErpStockTransfer" SET "status" = 'PARTIALLY_RECEIVED', "version" = "version" + 1
         WHERE "tenantId" = NEW."tenantId" AND "id" = t."id";
    ELSE
        UPDATE "ErpStockTransfer" SET "status" = 'COMPLETED', "completedAt" = m."occurredAt", "version" = "version" + 1
         WHERE "tenantId" = NEW."tenantId" AND "id" = t."id";
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_transfer_move ON "ErpStockMovementLine";
CREATE TRIGGER erp_stock_transfer_move AFTER INSERT ON "ErpStockMovementLine"
    FOR EACH ROW WHEN (NEW."kind" IN ('TRANSFER_OUT', 'TRANSFER_IN')) EXECUTE FUNCTION erp_stock_transfer_move();

-- ─── An exception: reported open, resolved once ────────────────────────────
CREATE OR REPLACE FUNCTION erp_stock_exception_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    resolves text[] := ARRAY['state', 'outcome', 'resolvedByUserId', 'resolvedAt', 'movementId', 'correctionId', 'version'];
    t RECORD;
    l RECORD;
    missing numeric;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."state" = 'RESOLVED' THEN
            RAISE EXCEPTION 'ERP_STOCK_EXCEPTION_RESOLVED: an exception is resolved once';
        END IF;
        IF (to_jsonb(NEW) - resolves) IS DISTINCT FROM (to_jsonb(OLD) - resolves)
           OR NEW."state" <> 'RESOLVED' OR NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_STOCK_FIXED: what was reported never changes';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."state" <> 'OPEN' OR NEW."version" <> 1 THEN
        RAISE EXCEPTION 'ERP_STOCK_EXCEPTION_INVALID: an exception begins open';
    END IF;
    SELECT * INTO t FROM "ErpStockTransfer" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."transferId" FOR UPDATE;
    SELECT * INTO l FROM "ErpStockTransferLine"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."transferLineId" AND "transferId" = NEW."transferId" FOR UPDATE;
    IF t."id" IS NULL OR l."id" IS NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_EXCEPTION_INVALID: it names a line of its transfer';
    END IF;
    NEW."warehouseId" := t."toWarehouseId";
    NEW."warehouseCode" := t."toWarehouseCode";
    NEW."itemId" := l."itemId";
    NEW."itemSku" := l."itemSku";
    NEW."lotCode" := l."lotCode";
    NEW."serialCode" := l."serialCode";
    NEW."unitCode" := l."unitCode";
    SELECT coalesce(sum("quantity"), 0) INTO missing FROM "ErpStockException"
     WHERE "tenantId" = NEW."tenantId" AND "transferLineId" = l."id" AND "state" = 'OPEN';
    IF NEW."quantity" > l."sent" - l."received" - missing THEN
        RAISE EXCEPTION 'ERP_STOCK_TRANSFER_EXCEEDED: no more is missing than is still on its way';
    END IF;
    IF NEW."exceptionNumber" <> (SELECT coalesce(max("exceptionNumber"), 0) + 1 FROM "ErpStockException" WHERE "tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'ERP_STOCK_NUMBER: exception numbers have no gap';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_exception_guard ON "ErpStockException";
CREATE TRIGGER erp_stock_exception_guard BEFORE INSERT OR UPDATE ON "ErpStockException"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_exception_guard();

-- What a resolution says happened is in the journal when it commits.
CREATE OR REPLACE FUNCTION erp_stock_exception_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    arrived RECORD;
BEGIN
    SELECT j."balanceKey" INTO arrived
      FROM "ErpStockMovement" m
      JOIN "ErpStockMovementLine" j ON j."tenantId" = m."tenantId" AND j."movementId" = m."id"
     WHERE m."tenantId" = NEW."tenantId" AND m."id" = NEW."movementId" AND m."kind" = 'TRANSFER_IN' AND m."sourceId" = NEW."transferId"
       AND j."sourceLineId" = NEW."transferLineId" AND j."onHandDelta" = NEW."quantity";
    IF arrived."balanceKey" IS NULL THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: a resolution posts the units it names';
    END IF;
    IF NEW."outcome" = 'WRITTEN_OFF' AND NOT EXISTS (
        SELECT 1 FROM "ErpStockCorrection" c
          JOIN "ErpStockMovementLine" j ON j."tenantId" = c."tenantId" AND j."movementId" = c."movementId"
         WHERE c."tenantId" = NEW."tenantId" AND c."id" = NEW."correctionId" AND c."status" = 'APPROVED'
           AND c."preparedByUserId" = NEW."reportedByUserId" AND c."decidedByUserId" = NEW."resolvedByUserId"
           AND jsonb_array_length(c."linesJson") = 1
           AND j."balanceKey" = arrived."balanceKey" AND j."onHandDelta" = -NEW."quantity") THEN
        RAISE EXCEPTION 'ERP_STOCK_INCOMPLETE: a write-off takes the arrived units out again';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_exception_posted ON "ErpStockException";
CREATE CONSTRAINT TRIGGER erp_stock_exception_posted AFTER UPDATE ON "ErpStockException"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_stock_exception_posted();

-- ─── A hand-back waits for what is on its way ──────────────────────────────
-- P25.2a's function, with the last check reading the transfers themselves:
-- the journal's sums do not say that a returned or written-off unit is settled
-- at a warehouse other than the one it was sent to.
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
        IF EXISTS (SELECT 1 FROM "ErpStockTransfer" t
                     JOIN "ErpStockTransferLine" l ON l."tenantId" = t."tenantId" AND l."transferId" = t."id"
                    WHERE t."tenantId" = NEW."tenantId" AND t."status" <> 'COMPLETED'
                      AND NEW."warehouseId" IN (t."fromWarehouseId", t."toWarehouseId")
                      AND l."received" < l."sent") THEN
            RAISE EXCEPTION 'ERP_STOCK_HANDBACK_IN_TRANSIT: a transfer is received or resolved first';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- ─── A freeze: kept as it was made, and lifted by somebody else ────────────
CREATE OR REPLACE FUNCTION erp_warehouse_freeze_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    lifted boolean := OLD."status" = 'FROZEN' AND NEW."status" = 'ACTIVE';
BEGIN
    IF OLD."status" = 'FROZEN' AND NEW."status" = 'FROZEN'
       AND (NEW."frozenAt", NEW."frozenByUserId", NEW."freezeCode") IS DISTINCT FROM (OLD."frozenAt", OLD."frozenByUserId", OLD."freezeCode") THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FREEZE_FIXED: a freeze keeps who made it, when and why';
    END IF;
    IF OLD."status" = 'FROZEN' AND NEW."status" NOT IN ('FROZEN', 'ACTIVE') THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FREEZE_FIXED: a freeze ends when it is lifted';
    END IF;
    IF NOT lifted THEN
        IF (NEW."lastUnfrozenAt", NEW."lastUnfrozenByUserId") IS DISTINCT FROM (OLD."lastUnfrozenAt", OLD."lastUnfrozenByUserId") THEN
            RAISE EXCEPTION 'ERP_WAREHOUSE_FREEZE_FIXED: an unfreeze is recorded when it happens';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."lastUnfrozenAt" IS NULL OR NEW."lastUnfrozenAt" IS NOT DISTINCT FROM OLD."lastUnfrozenAt" OR NEW."lastUnfrozenAt" < OLD."frozenAt"
       OR NEW."lastUnfrozenByUserId" IS NULL OR NEW."lastUnfrozenByUserId" = OLD."frozenByUserId" THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_SECOND_PERSON: a freeze is lifted by a person other than the one who made it';
    END IF;
    -- Nothing moves a frozen warehouse but a correction, and this update holds
    -- the row a correction waits for: the figures compared stay the figures.
    IF EXISTS (
        SELECT 1 FROM (
            SELECT "balanceKey", sum("onHandDelta") AS "onHand", sum("reservedDelta") AS "reserved"
              FROM "ErpStockMovementLine" WHERE "tenantId" = NEW."tenantId" AND "warehouseId" = NEW."id" GROUP BY "balanceKey") j
          FULL OUTER JOIN (
            SELECT "balanceKey", "onHand", "reserved"
              FROM "ErpStockBalance" WHERE "tenantId" = NEW."tenantId" AND "warehouseId" = NEW."id") b USING ("balanceKey")
          FULL OUTER JOIN (
            SELECT "balanceKey", sum("quantity" - "consumed" - "released") AS "open"
              FROM "ErpStockReservation" WHERE "tenantId" = NEW."tenantId" AND "warehouseId" = NEW."id" GROUP BY "balanceKey") r USING ("balanceKey")
         WHERE coalesce(j."onHand", 0) <> coalesce(b."onHand", 0) OR coalesce(j."reserved", 0) <> coalesce(b."reserved", 0)
            OR coalesce(r."open", 0) <> coalesce(b."reserved", 0)) THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_NOT_RECONCILED: the balances are not the sum of the journal';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_warehouse_freeze_guard ON "ErpWarehouse";
CREATE TRIGGER erp_warehouse_freeze_guard BEFORE UPDATE ON "ErpWarehouse"
    FOR EACH ROW EXECUTE FUNCTION erp_warehouse_freeze_guard();

-- ─── Grants: nothing is deleted ────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpStockTransfer", "ErpStockTransferLine", "ErpStockException" TO app_user;
        REVOKE DELETE ON "ErpStockTransfer", "ErpStockTransferLine", "ErpStockException" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpStockTransfer', 'ErpStockTransferLine', 'ErpStockException']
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
