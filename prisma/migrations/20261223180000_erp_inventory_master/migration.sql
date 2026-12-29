-- Inflect Business P25.1a: where stock is kept, who writes it, and how an
-- item is counted. Warehouses and bins, the stock authority windows (which
-- system writes each warehouse, U15), item stock rules, unit conversions,
-- barcodes, supplier terms and the purchasing policy.
--
-- Nothing here is a quantity on hand: the movement journal is P25.2a. All
-- eight tables are new, so an image from before this migration never reads
-- them and the previous image keeps running beside it.
--
-- Two existing tables gain a guard: an item keeps its base unit and its kind,
-- and a unit keeps its decimals, because every stock quantity is written in
-- them. No usecase has ever changed either.

-- CreateEnum
CREATE TYPE "ErpWarehouseStatus" AS ENUM ('ACTIVE', 'FROZEN', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ErpBinUse" AS ENUM ('STORAGE', 'QUARANTINE');

-- CreateEnum
CREATE TYPE "ErpStockWriter" AS ENUM ('ERP', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "ErpStockTracking" AS ENUM ('NONE', 'LOT', 'SERIAL');

-- CreateTable
CREATE TABLE "ErpWarehouse" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "warehouseLabel" TEXT NOT NULL,
    "status" "ErpWarehouseStatus" NOT NULL DEFAULT 'ACTIVE',
    "frozenAt" TIMESTAMP(3),
    "frozenByUserId" TEXT,
    "freezeCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpWarehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBin" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "binCode" TEXT NOT NULL,
    "binUse" "ErpBinUse" NOT NULL DEFAULT 'STORAGE',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpBin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpStockAuthority" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "writer" "ErpStockWriter" NOT NULL,
    "externalSystem" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "activationId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStockAuthority_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpItemStockRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "tracking" "ErpStockTracking" NOT NULL DEFAULT 'NONE',
    "expiryTracked" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpItemStockRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpItemUnitConversion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "numerator" INTEGER NOT NULL,
    "denominator" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "retiredAt" TIMESTAMP(3),
    "retiredByUserId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpItemUnitConversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpItemBarcode" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "retiredAt" TIMESTAMP(3),
    "retiredByUserId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpItemBarcode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpSupplierItemTerm" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "supplierSku" TEXT,
    "purchaseUnitId" TEXT NOT NULL,
    "minQuantity" TEXT NOT NULL,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpSupplierItemTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPurchasingPolicy" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "quantityToleranceBp" INTEGER NOT NULL DEFAULT 0,
    "priceToleranceBp" INTEGER NOT NULL DEFAULT 0,
    "amountToleranceMinor" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpPurchasingPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpWarehouse_tenantId_status_idx" ON "ErpWarehouse"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ErpWarehouse_tenantId_id_key" ON "ErpWarehouse"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpWarehouse_tenantId_warehouseCode_key" ON "ErpWarehouse"("tenantId", "warehouseCode");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBin_tenantId_id_key" ON "ErpBin"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBin_tenantId_warehouseId_binCode_key" ON "ErpBin"("tenantId", "warehouseId", "binCode");

-- CreateIndex
CREATE INDEX "ErpStockAuthority_tenantId_warehouseId_validFrom_idx" ON "ErpStockAuthority"("tenantId", "warehouseId", "validFrom");

-- CreateIndex
CREATE UNIQUE INDEX "ErpStockAuthority_tenantId_id_key" ON "ErpStockAuthority"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItemStockRule_tenantId_id_key" ON "ErpItemStockRule"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItemStockRule_tenantId_itemId_key" ON "ErpItemStockRule"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpItemUnitConversion_tenantId_itemId_unitId_idx" ON "ErpItemUnitConversion"("tenantId", "itemId", "unitId");

-- CreateIndex
CREATE INDEX "ErpItemUnitConversion_tenantId_unitId_idx" ON "ErpItemUnitConversion"("tenantId", "unitId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItemUnitConversion_tenantId_id_key" ON "ErpItemUnitConversion"("tenantId", "id");

-- CreateIndex
CREATE INDEX "ErpItemBarcode_tenantId_barcode_idx" ON "ErpItemBarcode"("tenantId", "barcode");

-- CreateIndex
CREATE INDEX "ErpItemBarcode_tenantId_itemId_idx" ON "ErpItemBarcode"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpItemBarcode_tenantId_unitId_idx" ON "ErpItemBarcode"("tenantId", "unitId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpItemBarcode_tenantId_id_key" ON "ErpItemBarcode"("tenantId", "id");

-- CreateIndex
CREATE INDEX "ErpSupplierItemTerm_tenantId_itemId_idx" ON "ErpSupplierItemTerm"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "ErpSupplierItemTerm_tenantId_purchaseUnitId_idx" ON "ErpSupplierItemTerm"("tenantId", "purchaseUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplierItemTerm_tenantId_id_key" ON "ErpSupplierItemTerm"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSupplierItemTerm_tenantId_supplierId_itemId_key" ON "ErpSupplierItemTerm"("tenantId", "supplierId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchasingPolicy_tenantId_id_key" ON "ErpPurchasingPolicy"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPurchasingPolicy_tenantId_key" ON "ErpPurchasingPolicy"("tenantId");

-- AddForeignKey
ALTER TABLE "ErpWarehouse" ADD CONSTRAINT "ErpWarehouse_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBin" ADD CONSTRAINT "ErpBin_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBin" ADD CONSTRAINT "ErpBin_tenantId_warehouseId_fkey" FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "ErpWarehouse"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockAuthority" ADD CONSTRAINT "ErpStockAuthority_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpStockAuthority" ADD CONSTRAINT "ErpStockAuthority_tenantId_warehouseId_fkey" FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "ErpWarehouse"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemStockRule" ADD CONSTRAINT "ErpItemStockRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemStockRule" ADD CONSTRAINT "ErpItemStockRule_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemUnitConversion" ADD CONSTRAINT "ErpItemUnitConversion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemUnitConversion" ADD CONSTRAINT "ErpItemUnitConversion_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemUnitConversion" ADD CONSTRAINT "ErpItemUnitConversion_tenantId_unitId_fkey" FOREIGN KEY ("tenantId", "unitId") REFERENCES "ErpUnit"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemBarcode" ADD CONSTRAINT "ErpItemBarcode_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemBarcode" ADD CONSTRAINT "ErpItemBarcode_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpItemBarcode" ADD CONSTRAINT "ErpItemBarcode_tenantId_unitId_fkey" FOREIGN KEY ("tenantId", "unitId") REFERENCES "ErpUnit"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSupplierItemTerm" ADD CONSTRAINT "ErpSupplierItemTerm_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSupplierItemTerm" ADD CONSTRAINT "ErpSupplierItemTerm_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId", "supplierId") REFERENCES "ErpSupplier"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSupplierItemTerm" ADD CONSTRAINT "ErpSupplierItemTerm_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "ErpItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpSupplierItemTerm" ADD CONSTRAINT "ErpSupplierItemTerm_tenantId_purchaseUnitId_fkey" FOREIGN KEY ("tenantId", "purchaseUnitId") REFERENCES "ErpUnit"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPurchasingPolicy" ADD CONSTRAINT "ErpPurchasingPolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── One of each in force ──────────────────────────────────────────────────
-- One open stock-writer window per warehouse, one conversion in force per item
-- and unit, one barcode in force per workspace and code.
CREATE UNIQUE INDEX "ErpStockAuthority_one_open_window" ON "ErpStockAuthority"("tenantId", "warehouseId") WHERE "validTo" IS NULL;
CREATE UNIQUE INDEX "ErpItemUnitConversion_one_in_force" ON "ErpItemUnitConversion"("tenantId", "itemId", "unitId") WHERE "active";
CREATE UNIQUE INDEX "ErpItemBarcode_one_in_force" ON "ErpItemBarcode"("tenantId", "barcode") WHERE "active";

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpWarehouse" ADD CONSTRAINT "ErpWarehouse_shape"
    CHECK (
        "warehouseCode" ~ '^[A-Z0-9][A-Z0-9._/-]{0,19}$'
        AND length(btrim("warehouseLabel")) BETWEEN 1 AND 120
        AND (("status" = 'FROZEN') = ("frozenAt" IS NOT NULL))
        AND (("status" = 'FROZEN') = ("freezeCode" IS NOT NULL))
        AND (("status" = 'FROZEN') = ("frozenByUserId" IS NOT NULL))
        AND ("freezeCode" IS NULL OR "freezeCode" ~ '^[A-Z][A-Z_]{0,39}$')
        AND "version" >= 1
    );

ALTER TABLE "ErpBin" ADD CONSTRAINT "ErpBin_shape"
    CHECK ("binCode" ~ '^[A-Z0-9][A-Z0-9._/-]{0,29}$' AND "version" >= 1);

ALTER TABLE "ErpStockAuthority" ADD CONSTRAINT "ErpStockAuthority_shape"
    CHECK (
        ("validTo" IS NULL OR "validTo" > "validFrom")
        AND ("externalSystem" IS NULL OR length(btrim("externalSystem")) BETWEEN 1 AND 80)
        AND (("writer" = 'ERP') = ("activationId" IS NOT NULL))
        AND ("writer" <> 'ERP' OR "externalSystem" IS NULL)
    );

ALTER TABLE "ErpItemStockRule" ADD CONSTRAINT "ErpItemStockRule_shape"
    CHECK ((NOT "expiryTracked" OR "tracking" = 'LOT') AND "version" >= 1);

ALTER TABLE "ErpItemUnitConversion" ADD CONSTRAINT "ErpItemUnitConversion_shape"
    CHECK (
        "numerator" BETWEEN 1 AND 1000000
        AND "denominator" BETWEEN 1 AND 1000000
        AND gcd("numerator", "denominator") = 1
        AND "active" = ("retiredAt" IS NULL)
        AND (NOT "active" OR "retiredByUserId" IS NULL)
    );

-- A twelve-digit code is a UPC-A, stored as the EAN-13 it is.
ALTER TABLE "ErpItemBarcode" ADD CONSTRAINT "ErpItemBarcode_shape"
    CHECK (
        ("barcode" COLLATE "C") ~ '^[!-~]([ -~]{0,62}[!-~])?$'
        AND "barcode" !~ '^[0-9]{12}$'
        AND "active" = ("retiredAt" IS NULL)
        AND (NOT "active" OR "retiredByUserId" IS NULL)
    );

ALTER TABLE "ErpSupplierItemTerm" ADD CONSTRAINT "ErpSupplierItemTerm_shape"
    CHECK (
        ("supplierSku" IS NULL OR length(btrim("supplierSku")) BETWEEN 1 AND 60)
        AND "minQuantity" ~ '^(0|[1-9][0-9]{0,13})(\.[0-9]{0,5}[1-9])?$'
        AND "minQuantity" <> '0'
        AND "leadTimeDays" BETWEEN 0 AND 730
        AND "unitPrice" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "currency" ~ '^[A-Z]{3}$'
        AND "version" >= 1
    );

ALTER TABLE "ErpPurchasingPolicy" ADD CONSTRAINT "ErpPurchasingPolicy_shape"
    CHECK (
        "quantityToleranceBp" BETWEEN 0 AND 10000
        AND "priceToleranceBp" BETWEEN 0 AND 10000
        AND "amountToleranceMinor" BETWEEN 0 AND 2000000000
        AND "version" >= 1
    );

-- ─── An item keeps its base unit and kind; a unit keeps its decimals ───────
-- Every stock quantity is written in the item's base unit at that unit's
-- decimals, so moving either would change what a stored figure means.
CREATE OR REPLACE FUNCTION erp_item_base_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."unitId" IS DISTINCT FROM OLD."unitId" OR NEW."itemKind" IS DISTINCT FROM OLD."itemKind" THEN
        RAISE EXCEPTION 'ERP_ITEM_BASE_FIXED: an item keeps its base unit and its kind';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_item_base_guard ON "ErpItem";
CREATE TRIGGER erp_item_base_guard BEFORE UPDATE ON "ErpItem"
    FOR EACH ROW EXECUTE FUNCTION erp_item_base_guard();

CREATE OR REPLACE FUNCTION erp_unit_decimals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."quantityDecimals" IS DISTINCT FROM OLD."quantityDecimals" THEN
        RAISE EXCEPTION 'ERP_ITEM_BASE_FIXED: a unit keeps its decimals';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_unit_decimals_guard ON "ErpUnit";
CREATE TRIGGER erp_unit_decimals_guard BEFORE UPDATE ON "ErpUnit"
    FOR EACH ROW EXECUTE FUNCTION erp_unit_decimals_guard();

-- ─── Warehouses and bins ───────────────────────────────────────────────────
-- A warehouse keeps its code. It is frozen and archived from ACTIVE and only
-- comes back to ACTIVE, and it is not archived while ERP writes its stock.
-- P25.2a adds: nor while it holds stock.
CREATE OR REPLACE FUNCTION erp_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'ACTIVE' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_WAREHOUSE_FIXED: a warehouse is written active';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."id", NEW."tenantId", NEW."warehouseCode", NEW."createdByUserId", NEW."createdAt")
       IS DISTINCT FROM (OLD."id", OLD."tenantId", OLD."warehouseCode", OLD."createdByUserId", OLD."createdAt") THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FIXED: a warehouse keeps its code and who wrote it';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_FIXED: a change moves the version by one';
    END IF;
    IF NEW."status" <> OLD."status" AND NEW."status" <> 'ACTIVE' AND OLD."status" <> 'ACTIVE' THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_STATUS: a warehouse is frozen or archived only while active';
    END IF;
    IF NEW."status" = 'ARCHIVED' AND OLD."status" <> 'ARCHIVED' AND EXISTS (
        SELECT 1 FROM "ErpStockAuthority" a
         WHERE a."tenantId" = NEW."tenantId" AND a."warehouseId" = NEW."id" AND a."validTo" IS NULL AND a."writer" = 'ERP') THEN
        RAISE EXCEPTION 'ERP_WAREHOUSE_STATUS: ERP writes this warehouse''s stock';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_warehouse_guard ON "ErpWarehouse";
CREATE TRIGGER erp_warehouse_guard BEFORE INSERT OR UPDATE ON "ErpWarehouse"
    FOR EACH ROW EXECUTE FUNCTION erp_warehouse_guard();

-- A bin keeps its warehouse, its code and its use. P25.2a adds: a bin holding
-- stock stays active.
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
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bin_guard ON "ErpBin";
CREATE TRIGGER erp_bin_guard BEFORE INSERT OR UPDATE ON "ErpBin"
    FOR EACH ROW EXECUTE FUNCTION erp_bin_guard();

-- ─── Who writes a warehouse's stock (U15) ──────────────────────────────────
-- A window is opened open, after every earlier one ended, and only ever
-- closed, once. The warehouse row's lock makes two openings take turns, and
-- the read after it sees what the first committed. No ERP window opens here:
-- the activation that approves one is P25.2a's, whose migration replaces the
-- refusal below with the check of that activation.
CREATE OR REPLACE FUNCTION erp_stock_authority_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."validTo" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_FIXED: a window is opened open';
        END IF;
        IF NEW."writer" = 'ERP' THEN
            RAISE EXCEPTION 'ERP_STOCK_AUTHORITY_ACTIVATION: only an approved activation opens an ERP window';
        END IF;
        PERFORM 1 FROM "ErpWarehouse" w
          WHERE w."tenantId" = NEW."tenantId" AND w."id" = NEW."warehouseId" FOR NO KEY UPDATE;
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
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_stock_authority_guard ON "ErpStockAuthority";
CREATE TRIGGER erp_stock_authority_guard BEFORE INSERT OR UPDATE ON "ErpStockAuthority"
    FOR EACH ROW EXECUTE FUNCTION erp_stock_authority_guard();

-- ─── How an item is tracked ────────────────────────────────────────────────
-- Goods only. P25.2a adds: tracking is frozen once the item has a movement.
CREATE OR REPLACE FUNCTION erp_item_stock_rule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i
                        WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_ITEM_NOT_GOODS: only goods are kept in stock';
        END IF;
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_ITEM_STOCK_RULE_FIXED: a rule starts at version one';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'tracking' - 'expiryTracked' - 'version' - 'updatedAt')
       IS DISTINCT FROM (to_jsonb(OLD) - 'tracking' - 'expiryTracked' - 'version' - 'updatedAt')
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ITEM_STOCK_RULE_FIXED: a rule keeps its item and moves its version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_item_stock_rule_guard ON "ErpItemStockRule";
CREATE TRIGGER erp_item_stock_rule_guard BEFORE INSERT OR UPDATE ON "ErpItemStockRule"
    FOR EACH ROW EXECUTE FUNCTION erp_item_stock_rule_guard();

-- ─── Units an item is counted in ───────────────────────────────────────────
-- Whether an item can be counted in a unit now: its base unit, or one with a
-- conversion in force. The share lock makes a concurrent retirement wait, and
-- then see the row this caller wrote.
CREATE OR REPLACE FUNCTION erp_item_counts_in(p_tenant text, p_item text, p_unit text) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpItem" i WHERE i."tenantId" = p_tenant AND i."id" = p_item AND i."unitId" = p_unit) THEN
        RETURN true;
    END IF;
    PERFORM 1 FROM "ErpItemUnitConversion" c
      WHERE c."tenantId" = p_tenant AND c."itemId" = p_item AND c."unitId" = p_unit AND c."active" FOR SHARE;
    RETURN FOUND;
END;
$$;

-- A conversion is written once and only retired, once, and never while a
-- barcode or a supplier's terms count in it: a box of 12 that became a box of
-- 10 would change what every label already printed means.
CREATE OR REPLACE FUNCTION erp_item_unit_conversion_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT NEW."active" THEN
            RAISE EXCEPTION 'ERP_ITEM_CONVERSION_FIXED: a conversion is written in force';
        END IF;
        IF EXISTS (SELECT 1 FROM "ErpItem" i
                    WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId" AND i."unitId" = NEW."unitId") THEN
            RAISE EXCEPTION 'ERP_ITEM_CONVERSION_BASE: the base unit needs no conversion';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'active' - 'retiredAt' - 'retiredByUserId') IS DISTINCT FROM (to_jsonb(OLD) - 'active' - 'retiredAt' - 'retiredByUserId')
       OR NOT OLD."active" OR NEW."active" THEN
        RAISE EXCEPTION 'ERP_ITEM_CONVERSION_FIXED: a conversion is only retired, once';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpItemBarcode" b
                WHERE b."tenantId" = NEW."tenantId" AND b."itemId" = NEW."itemId" AND b."unitId" = NEW."unitId" AND b."active")
       OR EXISTS (SELECT 1 FROM "ErpSupplierItemTerm" t
                WHERE t."tenantId" = NEW."tenantId" AND t."itemId" = NEW."itemId" AND t."purchaseUnitId" = NEW."unitId" AND t."active") THEN
        RAISE EXCEPTION 'ERP_ITEM_CONVERSION_IN_USE: a barcode or a supplier''s terms count in this unit';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_item_unit_conversion_guard ON "ErpItemUnitConversion";
CREATE TRIGGER erp_item_unit_conversion_guard BEFORE INSERT OR UPDATE ON "ErpItemUnitConversion"
    FOR EACH ROW EXECUTE FUNCTION erp_item_unit_conversion_guard();

-- A barcode is written once and only retired, once. It names goods, in a unit
-- the item is counted in.
CREATE OR REPLACE FUNCTION erp_item_barcode_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT NEW."active" THEN
            RAISE EXCEPTION 'ERP_ITEM_BARCODE_FIXED: a barcode is written in force';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpItem" i
                        WHERE i."tenantId" = NEW."tenantId" AND i."id" = NEW."itemId" AND i."itemKind" = 'GOODS') THEN
            RAISE EXCEPTION 'ERP_ITEM_NOT_GOODS: only goods are kept in stock';
        END IF;
        IF NOT erp_item_counts_in(NEW."tenantId", NEW."itemId", NEW."unitId") THEN
            RAISE EXCEPTION 'ERP_ITEM_UNIT_UNKNOWN: the item is not counted in this unit';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'active' - 'retiredAt' - 'retiredByUserId') IS DISTINCT FROM (to_jsonb(OLD) - 'active' - 'retiredAt' - 'retiredByUserId')
       OR NOT OLD."active" OR NEW."active" THEN
        RAISE EXCEPTION 'ERP_ITEM_BARCODE_FIXED: a barcode is only retired, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_item_barcode_guard ON "ErpItemBarcode";
CREATE TRIGGER erp_item_barcode_guard BEFORE INSERT OR UPDATE ON "ErpItemBarcode"
    FOR EACH ROW EXECUTE FUNCTION erp_item_barcode_guard();

-- ─── Supplier terms and the purchasing policy ──────────────────────────────
-- Terms keep their supplier and item, and while in force are in a unit the
-- item is counted in.
CREATE OR REPLACE FUNCTION erp_supplier_item_term_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_SUPPLIER_TERM_FIXED: terms start at version one';
        END IF;
    ELSIF (NEW."id", NEW."tenantId", NEW."supplierId", NEW."itemId", NEW."createdByUserId", NEW."createdAt")
          IS DISTINCT FROM (OLD."id", OLD."tenantId", OLD."supplierId", OLD."itemId", OLD."createdByUserId", OLD."createdAt")
          OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SUPPLIER_TERM_FIXED: terms keep their supplier and item and move their version by one';
    END IF;
    IF NEW."active" AND NOT erp_item_counts_in(NEW."tenantId", NEW."itemId", NEW."purchaseUnitId") THEN
        RAISE EXCEPTION 'ERP_ITEM_UNIT_UNKNOWN: the item is not counted in this unit';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_supplier_item_term_guard ON "ErpSupplierItemTerm";
CREATE TRIGGER erp_supplier_item_term_guard BEFORE INSERT OR UPDATE ON "ErpSupplierItemTerm"
    FOR EACH ROW EXECUTE FUNCTION erp_supplier_item_term_guard();

CREATE OR REPLACE FUNCTION erp_purchasing_policy_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PURCHASING_POLICY_FIXED: the policy starts at version one';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."id", NEW."tenantId", NEW."createdAt") IS DISTINCT FROM (OLD."id", OLD."tenantId", OLD."createdAt")
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PURCHASING_POLICY_FIXED: a change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchasing_policy_guard ON "ErpPurchasingPolicy";
CREATE TRIGGER erp_purchasing_policy_guard BEFORE INSERT OR UPDATE ON "ErpPurchasingPolicy"
    FOR EACH ROW EXECUTE FUNCTION erp_purchasing_policy_guard();

-- Archived, closed or retired, never deleted, by the application. A tenant
-- purge, run by the owning role, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpWarehouse", "ErpBin", "ErpStockAuthority", "ErpItemStockRule", "ErpItemUnitConversion", "ErpItemBarcode", "ErpSupplierItemTerm", "ErpPurchasingPolicy" TO app_user;
        REVOKE DELETE ON "ErpWarehouse", "ErpBin", "ErpStockAuthority", "ErpItemStockRule", "ErpItemUnitConversion", "ErpItemBarcode", "ErpSupplierItemTerm", "ErpPurchasingPolicy" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpWarehouse', 'ErpBin', 'ErpStockAuthority', 'ErpItemStockRule', 'ErpItemUnitConversion', 'ErpItemBarcode', 'ErpSupplierItemTerm', 'ErpPurchasingPolicy']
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
