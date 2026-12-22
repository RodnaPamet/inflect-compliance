-- Inflect Business P16.3b: open items kept — allocations, disputes and due reminders.

CREATE TABLE "ErpAllocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "debitItemId" TEXT NOT NULL,
    "creditItemId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "allocationDay" DATE NOT NULL,
    "allocationSource" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "reversedAt" TIMESTAMP(3),
    "reversedByUserId" TEXT,
    "reversalCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpAllocation_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ErpOpenItemDispute" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "openItemId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "disputeCode" TEXT NOT NULL,
    "disputeStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "raisedByUserId" TEXT,
    "raisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolutionCode" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpOpenItemDispute_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ErpDueReminder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "openItemId" TEXT NOT NULL,
    "reminderStage" TEXT NOT NULL,
    "dueDay" DATE NOT NULL,
    "outstandingMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "deliveryStatus" TEXT NOT NULL DEFAULT 'QUEUED',
    "deliveryRef" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "asOfDay" DATE NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDueReminder_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpAllocation_tenantId_bookId_createdAt_idx" ON "ErpAllocation"("tenantId", "bookId", "createdAt");

-- CreateIndex
CREATE INDEX "ErpAllocation_tenantId_debitItemId_idx" ON "ErpAllocation"("tenantId", "debitItemId");

-- CreateIndex
CREATE INDEX "ErpAllocation_tenantId_creditItemId_idx" ON "ErpAllocation"("tenantId", "creditItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpAllocation_tenantId_commandId_key" ON "ErpAllocation"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpOpenItemDispute_tenantId_openItemId_idx" ON "ErpOpenItemDispute"("tenantId", "openItemId");

-- CreateIndex
CREATE INDEX "ErpOpenItemDispute_tenantId_bookId_disputeStatus_idx" ON "ErpOpenItemDispute"("tenantId", "bookId", "disputeStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ErpOpenItemDispute_tenantId_commandId_key" ON "ErpOpenItemDispute"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpDueReminder_tenantId_bookId_createdAt_idx" ON "ErpDueReminder"("tenantId", "bookId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDueReminder_tenantId_openItemId_reminderStage_key" ON "ErpDueReminder"("tenantId", "openItemId", "reminderStage");

-- AddForeignKey
ALTER TABLE "ErpAllocation" ADD CONSTRAINT "ErpAllocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpOpenItemDispute" ADD CONSTRAINT "ErpOpenItemDispute_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDueReminder" ADD CONSTRAINT "ErpDueReminder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One open dispute per item.
CREATE UNIQUE INDEX "ErpOpenItemDispute_one_open_per_item" ON "ErpOpenItemDispute"("tenantId", "openItemId") WHERE "disputeStatus" = 'OPEN';

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpAllocation" ADD CONSTRAINT "ErpAllocation_shape"
    CHECK ("amountMinor" BETWEEN 1 AND 2000000000
       AND "currency" ~ '^[A-Z]{3}$'
       AND "debitItemId" <> "creditItemId"
       AND "allocationSource" ~ '^[A-Z][A-Z0-9_]{1,31}$'
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND "version" >= 1
       AND (("reversedAt" IS NULL AND "reversalCode" IS NULL AND "reversedByUserId" IS NULL)
         OR ("reversedAt" IS NOT NULL AND "reversalCode" IN ('ENTERED_IN_ERROR', 'WRONG_ITEM', 'WRONG_AMOUNT', 'SOURCE_REVERSED'))));

ALTER TABLE "ErpOpenItemDispute" ADD CONSTRAINT "ErpOpenItemDispute_shape"
    CHECK ("amountMinor" BETWEEN 1 AND 2000000000
       AND "disputeCode" IN ('PRICE', 'QUANTITY', 'NOT_DELIVERED', 'QUALITY', 'DUPLICATE', 'OTHER')
       AND char_length("commandId") BETWEEN 1 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND "version" >= 1
       AND (("disputeStatus" = 'OPEN' AND "resolutionCode" IS NULL AND "resolvedAt" IS NULL AND "resolvedByUserId" IS NULL)
         OR ("disputeStatus" = 'RESOLVED' AND "resolvedAt" IS NOT NULL
             AND "resolutionCode" IN ('UPHELD', 'WITHDRAWN', 'CREDITED'))));

ALTER TABLE "ErpDueReminder" ADD CONSTRAINT "ErpDueReminder_shape"
    CHECK ("reminderStage" IN ('DUE_SOON', 'OVERDUE', 'OVERDUE_30')
       AND "channel" = 'TEST_SINK'
       AND "outstandingMinor" BETWEEN 1 AND 2000000000
       AND "currency" ~ '^[A-Z]{3}$'
       AND (("deliveryStatus" = 'QUEUED' AND "deliveryRef" IS NULL AND "deliveredAt" IS NULL)
         OR ("deliveryStatus" = 'SENT' AND "deliveredAt" IS NOT NULL AND char_length("deliveryRef") BETWEEN 1 AND 120)));

-- ─── An allocation: two items of one counterparty on one control account,
-- never beyond either item's amount; reversed once, never edited ───────────
CREATE OR REPLACE FUNCTION erp_allocation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    d RECORD;
    c RECORD;
    used bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."reversedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_FIXED: an allocation begins live';
        END IF;
        -- The book's lock: every allocation of the book is counted in turn.
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        SELECT * INTO d FROM "ErpOpenItem" WHERE "id" = NEW."debitItemId";
        SELECT * INTO c FROM "ErpOpenItem" WHERE "id" = NEW."creditItemId";
        IF d."id" IS NULL OR c."id" IS NULL
           OR d."tenantId" <> NEW."tenantId" OR c."tenantId" <> NEW."tenantId"
           OR d."bookId" <> NEW."bookId" OR c."bookId" <> NEW."bookId" THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_INVALID: both items are the book''s';
        END IF;
        IF d."signedMinor" <= 0 OR c."signedMinor" >= 0 THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_INVALID: a debit item meets a credit item';
        END IF;
        IF d."accountId" <> NEW."accountId" OR c."accountId" <> NEW."accountId"
           OR d."counterpartyKind" <> c."counterpartyKind"
           OR d."customerId" IS DISTINCT FROM c."customerId" OR d."supplierId" IS DISTINCT FROM c."supplierId"
           OR d."currency" <> NEW."currency" OR c."currency" <> NEW."currency" THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_INVALID: both items are one counterparty''s, on one account, in one currency';
        END IF;
        IF NEW."allocationDay" < d."entryDate" OR NEW."allocationDay" < c."entryDate" THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_INVALID: an allocation is on or after both items';
        END IF;
        SELECT coalesce(sum("amountMinor"), 0) INTO used FROM "ErpAllocation"
         WHERE "debitItemId" = d."id" AND "reversedAt" IS NULL;
        IF used + NEW."amountMinor" > d."signedMinor" THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_EXCEEDS: the debit item has % left', d."signedMinor" - used;
        END IF;
        SELECT coalesce(sum("amountMinor"), 0) INTO used FROM "ErpAllocation"
         WHERE "creditItemId" = c."id" AND "reversedAt" IS NULL;
        IF used + NEW."amountMinor" > -c."signedMinor" THEN
            RAISE EXCEPTION 'ERP_ALLOCATION_EXCEEDS: the credit item has % left', -c."signedMinor" - used;
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."reversedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_ALLOCATION_FIXED: a reversed allocation never changes';
    END IF;
    IF (to_jsonb(NEW) - 'reversedAt' - 'reversedByUserId' - 'reversalCode' - 'version')
       IS DISTINCT FROM (to_jsonb(OLD) - 'reversedAt' - 'reversedByUserId' - 'reversalCode' - 'version')
       OR NEW."reversedAt" IS NULL OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_ALLOCATION_FIXED: an allocation is only reversed, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_allocation_guard ON "ErpAllocation";
CREATE TRIGGER erp_allocation_guard BEFORE INSERT OR UPDATE ON "ErpAllocation"
    FOR EACH ROW EXECUTE FUNCTION erp_allocation_guard();

-- ─── A dispute: raised on an item of the book, resolved once ──────────────
CREATE OR REPLACE FUNCTION erp_open_item_dispute_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    i RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."disputeStatus" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_DISPUTE_FIXED: a dispute begins open';
        END IF;
        SELECT * INTO i FROM "ErpOpenItem" WHERE "id" = NEW."openItemId";
        IF i."id" IS NULL OR i."tenantId" <> NEW."tenantId" OR i."bookId" <> NEW."bookId" THEN
            RAISE EXCEPTION 'ERP_DISPUTE_INVALID: the item is the book''s';
        END IF;
        IF NEW."amountMinor" > abs(i."signedMinor") THEN
            RAISE EXCEPTION 'ERP_DISPUTE_INVALID: a dispute is at most the item''s amount';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."disputeStatus" <> 'OPEN' THEN
        RAISE EXCEPTION 'ERP_DISPUTE_FIXED: a resolved dispute never changes';
    END IF;
    IF (to_jsonb(NEW) - 'disputeStatus' - 'resolutionCode' - 'resolvedByUserId' - 'resolvedAt' - 'version')
       IS DISTINCT FROM (to_jsonb(OLD) - 'disputeStatus' - 'resolutionCode' - 'resolvedByUserId' - 'resolvedAt' - 'version')
       OR NEW."disputeStatus" <> 'RESOLVED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DISPUTE_FIXED: a dispute is only resolved, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_open_item_dispute_guard ON "ErpOpenItemDispute";
CREATE TRIGGER erp_open_item_dispute_guard BEFORE INSERT OR UPDATE ON "ErpOpenItemDispute"
    FOR EACH ROW EXECUTE FUNCTION erp_open_item_dispute_guard();

-- ─── A reminder: about a customer's receivable, queued then sent once ──────
CREATE OR REPLACE FUNCTION erp_due_reminder_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    i RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."deliveryStatus" <> 'QUEUED' THEN
            RAISE EXCEPTION 'ERP_REMINDER_FIXED: a reminder begins queued';
        END IF;
        SELECT * INTO i FROM "ErpOpenItem" WHERE "id" = NEW."openItemId";
        IF i."id" IS NULL OR i."tenantId" <> NEW."tenantId" OR i."bookId" <> NEW."bookId"
           OR i."counterpartyKind" <> 'CUSTOMER' OR i."customerId" <> NEW."customerId" OR i."signedMinor" <= 0
           OR i."currency" <> NEW."currency" OR NEW."outstandingMinor" > i."signedMinor" THEN
            RAISE EXCEPTION 'ERP_REMINDER_INVALID: a reminder is about a customer''s receivable of the book';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."deliveryStatus" <> 'QUEUED' THEN
        RAISE EXCEPTION 'ERP_REMINDER_FIXED: a sent reminder never changes';
    END IF;
    IF (to_jsonb(NEW) - 'deliveryStatus' - 'deliveryRef' - 'deliveredAt')
       IS DISTINCT FROM (to_jsonb(OLD) - 'deliveryStatus' - 'deliveryRef' - 'deliveredAt')
       OR NEW."deliveryStatus" <> 'SENT' THEN
        RAISE EXCEPTION 'ERP_REMINDER_FIXED: a reminder is only marked sent, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_due_reminder_guard ON "ErpDueReminder";
CREATE TRIGGER erp_due_reminder_guard BEFORE INSERT OR UPDATE ON "ErpDueReminder"
    FOR EACH ROW EXECUTE FUNCTION erp_due_reminder_guard();

-- Kept with the book: the application deletes none. A tenant purge retains
-- allocations and disputes; reminders are operational and purged.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpAllocation", "ErpOpenItemDispute", "ErpDueReminder" TO app_user;
        REVOKE DELETE ON "ErpAllocation", "ErpOpenItemDispute", "ErpDueReminder" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpAllocation', 'ErpOpenItemDispute', 'ErpDueReminder']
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
