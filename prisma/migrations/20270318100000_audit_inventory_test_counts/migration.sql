-- Infleqt Audit 7b-1: the day of a stock count.
--
-- Additive: four tables. The build before it runs unchanged on it.

-- CreateTable
CREATE TABLE "AuditInventoryCount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "datasetId" TEXT,
    "datasetHash" TEXT,
    "listDay" DATE,
    "currency" CHAR(3),
    "places" TEXT[],
    "byPlace" BOOLEAN NOT NULL,
    "method" TEXT NOT NULL,
    "methodVersion" INTEGER NOT NULL,
    "sizeBasis" TEXT,
    "tolerable" DECIMAL(30,6),
    "certainty" INTEGER,
    "factor" DECIMAL(4,2),
    "sampleAsked" INTEGER,
    "sizeReason" TEXT,
    "populationUnits" INTEGER,
    "populationValue" DECIMAL(30,6),
    "leftOut" JSONB,
    "steps" JSONB,
    "interval" DECIMAL(30,2),
    "startAt" DECIMAL(30,2),
    "seed" TEXT,
    "redrawReason" TEXT,
    "countedOn" DATE NOT NULL,
    "countMoment" TEXT NOT NULL,
    "setAsideAt" TIMESTAMP(3),
    "setAsideByUserId" TEXT,
    "setAsideCode" TEXT,
    "setAsideNote" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "commandKey" VARCHAR(64) NOT NULL,
    "drawnByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryCountPlace" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "place" VARCHAR(100) NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "countedOn" DATE,
    "countMoment" TEXT,
    "lastReceiptNo" VARCHAR(100),
    "lastIssueNo" VARCHAR(100),
    "notBookedYet" TEXT,
    "countedByNames" TEXT,
    "attendedByNames" TEXT,
    "countMemo" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCountPlace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryCountLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "itemCode" TEXT,
    "place" TEXT NOT NULL,
    "itemName" TEXT,
    "productGroup" TEXT,
    "unit" TEXT,
    "bookQuantity" DECIMAL(30,6),
    "bookValue" DECIMAL(30,6),
    "inList" TEXT NOT NULL,
    "listLineNo" INTEGER,
    "hitAt" DECIMAL(30,6),
    "runningTo" DECIMAL(30,6),
    "addedByUserId" TEXT,
    "commandKey" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCountLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryCountEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "countId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "round" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" DECIMAL(21,6),
    "typedAs" VARCHAR(60),
    "notClients" DECIMAL(21,6) NOT NULL DEFAULT 0,
    "damaged" DECIMAL(21,6) NOT NULL DEFAULT 0,
    "spot" VARCHAR(60),
    "replacesEntryId" TEXT,
    "countedOn" DATE NOT NULL,
    "countedAt" TIMESTAMPTZ(3),
    "cameIn" DECIMAL(21,6) NOT NULL DEFAULT 0,
    "wentOut" DECIMAL(21,6) NOT NULL DEFAULT 0,
    "fromPaper" BOOLEAN NOT NULL DEFAULT false,
    "remarkCode" TEXT,
    "stockCountNote" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryCountEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditInventoryCount_tenantId_datasetId_idx" ON "AuditInventoryCount"("tenantId", "datasetId");

-- CreateIndex
CREATE INDEX "AuditInventoryCount_tenantId_createdAt_idx" ON "AuditInventoryCount"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCount_tenantId_id_key" ON "AuditInventoryCount"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCount_tenantId_auditId_number_key" ON "AuditInventoryCount"("tenantId", "auditId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCount_tenantId_commandKey_key" ON "AuditInventoryCount"("tenantId", "commandKey");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountPlace_tenantId_countId_place_ordinal_key" ON "AuditInventoryCountPlace"("tenantId", "countId", "place", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountPlace_tenantId_commandKey_key" ON "AuditInventoryCountPlace"("tenantId", "commandKey");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountLine_tenantId_countId_id_key" ON "AuditInventoryCountLine"("tenantId", "countId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountLine_tenantId_countId_itemCode_place_key" ON "AuditInventoryCountLine"("tenantId", "countId", "itemCode", "place");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountLine_tenantId_commandKey_key" ON "AuditInventoryCountLine"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventoryCountEntry_tenantId_countId_lineId_idx" ON "AuditInventoryCountEntry"("tenantId", "countId", "lineId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountEntry_tenantId_lineId_ordinal_key" ON "AuditInventoryCountEntry"("tenantId", "lineId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountEntry_tenantId_replacesEntryId_key" ON "AuditInventoryCountEntry"("tenantId", "replacesEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryCountEntry_tenantId_commandKey_key" ON "AuditInventoryCountEntry"("tenantId", "commandKey");

-- AddForeignKey
ALTER TABLE "AuditInventoryCount" ADD CONSTRAINT "AuditInventoryCount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCount" ADD CONSTRAINT "AuditInventoryCount_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- Asked at the end of the transaction, because deleting an audit deletes its
-- datasets first and its counts after.
ALTER TABLE "AuditInventoryCount" ADD CONSTRAINT "AuditInventoryCount_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "AuditInventoryCountPlace" ADD CONSTRAINT "AuditInventoryCountPlace_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCountLine" ADD CONSTRAINT "AuditInventoryCountLine_tenantId_countId_fkey" FOREIGN KEY ("tenantId", "countId") REFERENCES "AuditInventoryCount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryCountEntry" ADD CONSTRAINT "AuditInventoryCountEntry_tenantId_countId_lineId_fkey" FOREIGN KEY ("tenantId", "countId", "lineId") REFERENCES "AuditInventoryCountLine"("tenantId", "countId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What a row may hold ───────────────────────────────────────────────────
-- The last line, not the first: the error of a CHECK prints the row, so the
-- usecase asks each of these before it writes.

ALTER TABLE "AuditInventoryCount"
    ADD CONSTRAINT "AuditInventoryCount_method_known" CHECK ("method" IN ('VALUE', 'RANDOM', 'NO_LIST')),
    ADD CONSTRAINT "AuditInventoryCount_moment_known" CHECK ("countMoment" IN ('START_OF_DAY', 'END_OF_DAY')),
    ADD CONSTRAINT "AuditInventoryCount_list_shape" CHECK (
        ("method" = 'NO_LIST') = ("datasetId" IS NULL)
        AND ("datasetId" IS NULL) = ("datasetHash" IS NULL)
        AND ("datasetId" IS NULL) = ("listDay" IS NULL)
        AND ("datasetId" IS NULL) = ("sizeBasis" IS NULL)
        AND ("datasetId" IS NULL) = ("populationUnits" IS NULL)
        AND ("datasetId" IS NULL) = ("leftOut" IS NULL)),
    ADD CONSTRAINT "AuditInventoryCount_size_shape" CHECK (
        ("sizeBasis" IS NULL OR "sizeBasis" IN ('FROM_MISSTATEMENT', 'TYPED'))
        AND COALESCE("sizeBasis" = 'TYPED', false) = ("sampleAsked" IS NOT NULL)
        AND COALESCE("sizeBasis" = 'TYPED', false) = ("sizeReason" IS NOT NULL)),
    ADD CONSTRAINT "AuditInventoryCount_value_shape" CHECK (
        ("method" = 'VALUE') = ("tolerable" IS NOT NULL)
        AND ("method" = 'VALUE') = ("certainty" IS NOT NULL)
        AND ("method" = 'VALUE') = ("factor" IS NOT NULL)
        AND ("method" = 'VALUE') = ("interval" IS NOT NULL)
        AND ("method" = 'VALUE') = ("steps" IS NOT NULL)
        AND ("method" = 'VALUE' OR "startAt" IS NULL)
        AND ("method" <> 'VALUE' OR ("currency" IS NOT NULL AND "populationValue" IS NOT NULL))),
    ADD CONSTRAINT "AuditInventoryCount_random_shape" CHECK (("method" = 'RANDOM') = ("seed" IS NOT NULL)),
    ADD CONSTRAINT "AuditInventoryCount_set_aside_shape" CHECK (
        ("setAsideAt" IS NULL) = ("setAsideByUserId" IS NULL)
        AND ("setAsideAt" IS NULL) = ("setAsideCode" IS NULL)
        AND ("setAsideAt" IS NOT NULL OR "setAsideNote" IS NULL)
        AND ("setAsideCode" IS NULL OR "setAsideCode" IN ('WRONG_LIST', 'WRONG_SETTINGS', 'COUNT_CANCELLED', 'OTHER_REASON'))
        AND (COALESCE("setAsideCode", '') <> 'OTHER_REASON' OR "setAsideNote" IS NOT NULL));

ALTER TABLE "AuditInventoryCountPlace"
    ADD CONSTRAINT "AuditInventoryCountPlace_day_shape" CHECK (
        ("countedOn" IS NULL) = ("countMoment" IS NULL)
        AND ("countMoment" IS NULL OR "countMoment" IN ('START_OF_DAY', 'END_OF_DAY')));

ALTER TABLE "AuditInventoryCountLine"
    ADD CONSTRAINT "AuditInventoryCountLine_known" CHECK (
        "basis" IN ('CERTAIN', 'DRAWN', 'PICKED', 'FLOOR') AND "inList" IN ('YES', 'OTHER_PLACE', 'NO', 'NO_LIST')),
    ADD CONSTRAINT "AuditInventoryCountLine_named" CHECK ("itemCode" IS NOT NULL OR "itemName" IS NOT NULL),
    ADD CONSTRAINT "AuditInventoryCountLine_added_shape" CHECK (
        ("basis" IN ('PICKED', 'FLOOR')) = ("addedByUserId" IS NOT NULL)
        AND ("basis" IN ('PICKED', 'FLOOR')) = ("commandKey" IS NOT NULL)
        AND ("basis" IN ('PICKED', 'FLOOR') OR ("inList" = 'YES' AND "itemCode" IS NOT NULL AND "listLineNo" IS NOT NULL))),
    ADD CONSTRAINT "AuditInventoryCountLine_hit_shape" CHECK (
        ("hitAt" IS NULL) = ("runningTo" IS NULL) AND ("hitAt" IS NULL OR "basis" = 'DRAWN')),
    -- Only what the list holds has a figure of the book.
    ADD CONSTRAINT "AuditInventoryCountLine_book_shape" CHECK (
        "inList" = 'YES' OR ("bookQuantity" IS NULL AND "bookValue" IS NULL AND "listLineNo" IS NULL));

ALTER TABLE "AuditInventoryCountEntry"
    ADD CONSTRAINT "AuditInventoryCountEntry_kind_known" CHECK ("kind" IN ('COUNTED', 'CHECKED_OTHERWISE', 'NOT_COUNTED', 'ASKED_AGAIN', 'WITHDRAWN')),
    ADD CONSTRAINT "AuditInventoryCountEntry_quantity_shape" CHECK (
        ("kind" IN ('COUNTED', 'CHECKED_OTHERWISE')) = ("quantity" IS NOT NULL)
        AND ("quantity" IS NOT NULL OR "typedAs" IS NULL)
        AND COALESCE("quantity", 0) >= 0 AND "notClients" >= 0 AND "damaged" >= 0
        AND "notClients" + "damaged" <= COALESCE("quantity", 0)
        AND "cameIn" >= 0 AND "wentOut" >= 0
        AND ("quantity" IS NOT NULL OR ("cameIn" = 0 AND "wentOut" = 0))),
    ADD CONSTRAINT "AuditInventoryCountEntry_remark_shape" CHECK (
        ("remarkCode" IS NULL OR "remarkCode" IN ('TYPING_MISTAKE', 'COUNTED_AGAIN', 'NO_ACCESS', 'CONFIRMED_BY_HOLDER', 'SHIPPING_DOCUMENTS', 'LATER_SALE', 'OTHER'))
        AND ("remarkCode" IS NOT NULL OR ("replacesEntryId" IS NULL AND "kind" NOT IN ('NOT_COUNTED', 'CHECKED_OTHERWISE')))
        AND ("kind" <> 'CHECKED_OTHERWISE' OR "remarkCode" IN ('CONFIRMED_BY_HOLDER', 'SHIPPING_DOCUMENTS', 'LATER_SALE', 'OTHER'))
        AND (COALESCE("remarkCode", '') <> 'OTHER' OR "stockCountNote" IS NOT NULL)),
    ADD CONSTRAINT "AuditInventoryCountEntry_order" CHECK ("ordinal" >= 1 AND "round" >= 1 AND "round" <= "ordinal");

-- ─── Added to, and set aside once ──────────────────────────────────────────

-- What was made by mistake is set aside, once, with who, when and why. Nothing
-- else of it moves then or after. For every table of the inventory work that has
-- these columns; one with a `version` counts it up. These triggers refuse a change,
-- for every role. A delete is refused to the app's own role by its grants, below;
-- the owning role keeps it, for the end of an audit and of a workspace.
CREATE FUNCTION audit_inventory_set_aside() RETURNS trigger AS $$
DECLARE
    aside CONSTANT text[] := ARRAY['version', 'setAsideAt', 'setAsideByUserId', 'setAsideCode', 'setAsideNote'];
    was CONSTANT jsonb := to_jsonb(OLD);
    is_now CONSTANT jsonb := to_jsonb(NEW);
BEGIN
    IF (is_now - aside) IS DISTINCT FROM (was - aside)
       OR (is_now ->> 'version')::int IS DISTINCT FROM (was ->> 'version')::int + 1 THEN
        RAISE EXCEPTION 'AUDIT_INVENTORY_ADDED_ONLY: % is only set aside', TG_TABLE_NAME USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_inventory_set_aside BEFORE UPDATE ON "AuditInventoryCount"
    FOR EACH ROW WHEN (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL)
    EXECUTE FUNCTION audit_inventory_set_aside();
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCount"
    FOR EACH ROW WHEN (NOT (OLD."setAsideAt" IS NULL AND NEW."setAsideAt" IS NOT NULL))
    EXECUTE FUNCTION audit_inventory_added_only('sizeReason', 'redrawReason', 'setAsideNote');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCountPlace"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('notBookedYet', 'countedByNames', 'attendedByNames', 'countMemo');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCountLine"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only();
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryCountEntry"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('stockCountNote');

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditInventoryCount', 'AuditInventoryCountPlace', 'AuditInventoryCountLine', 'AuditInventoryCountEntry'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        -- The default privileges grant everything, so it is taken back by name.
        EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END LOOP;
END $$;
-- To set one aside.
GRANT UPDATE ON "AuditInventoryCount" TO app_user;
