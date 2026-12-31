-- Infleqt Audit 7a: the inventory register, and the balance in the accounts.
--
-- Additive: two indexes, two tables, and one unique index that asks for less
-- than before. The build before it runs unchanged on it.

-- ─── The register's two orders ─────────────────────────────────────────────

-- By code, and the search for a code by its beginning. In byte order, because
-- the primary key follows the database's collation, which differs between
-- servers. Every row of a stock list has no `latestUnitValue`, and most rows of
-- the other kinds have one, so those stay out.
CREATE INDEX "AuditDatasetItem_listed_by_code" ON "AuditDatasetItem"("tenantId", "datasetId", "itemCode" COLLATE "C")
    WHERE "latestUnitValue" IS NULL;

-- Largest value first.
CREATE INDEX "AuditDatasetItem_listed_by_value" ON "AuditDatasetItem"("tenantId", "datasetId", "value" DESC NULLS LAST, "itemCode" COLLATE "C")
    WHERE "latestUnitValue" IS NULL;

-- ─── The same file again, once its lines were removed ──────────────────────

-- An audit whose lines were removed and which is opened again takes the client's
-- file once more, beside the dataset that keeps its summaries.
DROP INDEX "AuditDataset_one_complete_per_content";
CREATE UNIQUE INDEX "AuditDataset_one_complete_per_content" ON "AuditDataset"("tenantId", "auditId", "datasetKind", "contentHash")
    WHERE "status" = 'COMPLETE' AND "linesRemovedAt" IS NULL;

-- ─── The balance in the accounts ───────────────────────────────────────────

-- CreateTable
CREATE TABLE "AuditInventoryLedgerBalance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "balanceOn" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "balance" DECIMAL(30,6) NOT NULL,
    "accounts" VARCHAR(200) NOT NULL,
    "readFrom" VARCHAR(200) NOT NULL,
    "ledgerDifferenceNote" TEXT,
    "commandKey" VARCHAR(64) NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditInventoryLedgerBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditInventoryLedgerBalanceList" (
    "tenantId" TEXT NOT NULL,
    "balanceId" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "datasetHash" TEXT NOT NULL,
    "listTotal" DECIMAL(30,6) NOT NULL,
    "linesWithoutValue" INTEGER NOT NULL,

    CONSTRAINT "AuditInventoryLedgerBalanceList_pkey" PRIMARY KEY ("tenantId","balanceId","datasetId")
);

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryLedgerBalance_tenantId_id_key" ON "AuditInventoryLedgerBalance"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryLedgerBalance_tenantId_auditId_ordinal_key" ON "AuditInventoryLedgerBalance"("tenantId", "auditId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "AuditInventoryLedgerBalance_tenantId_commandKey_key" ON "AuditInventoryLedgerBalance"("tenantId", "commandKey");

-- CreateIndex
CREATE INDEX "AuditInventoryLedgerBalanceList_tenantId_datasetId_idx" ON "AuditInventoryLedgerBalanceList"("tenantId", "datasetId");

-- AddForeignKey
ALTER TABLE "AuditInventoryLedgerBalance" ADD CONSTRAINT "AuditInventoryLedgerBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryLedgerBalance" ADD CONSTRAINT "AuditInventoryLedgerBalance_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditInventoryLedgerBalanceList" ADD CONSTRAINT "AuditInventoryLedgerBalanceList_tenantId_balanceId_fkey" FOREIGN KEY ("tenantId", "balanceId") REFERENCES "AuditInventoryLedgerBalance"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- Asked at the end of the transaction, because deleting an audit deletes its
-- datasets first and its balances after.
ALTER TABLE "AuditInventoryLedgerBalanceList" ADD CONSTRAINT "AuditInventoryLedgerBalanceList_tenantId_datasetId_fkey" FOREIGN KEY ("tenantId", "datasetId") REFERENCES "AuditDataset"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- What the auditor records of inventory is never changed. The one update let
-- through is a key rotation's: a sealed column, named as the trigger's argument,
-- goes from one envelope to another and nothing else moves.
CREATE FUNCTION audit_inventory_added_only() RETURNS trigger AS $$
DECLARE
    sealed CONSTANT text[] := COALESCE(TG_ARGV, ARRAY[]::text[]);
    was CONSTANT jsonb := to_jsonb(OLD);
    is_now CONSTANT jsonb := to_jsonb(NEW);
    name text;
BEGIN
    IF (is_now - sealed) IS DISTINCT FROM (was - sealed) THEN
        RAISE EXCEPTION 'AUDIT_INVENTORY_ADDED_ONLY: % is only added to', TG_TABLE_NAME USING ERRCODE = 'P0001';
    END IF;
    FOREACH name IN ARRAY sealed LOOP
        IF is_now ->> name IS DISTINCT FROM was ->> name
           AND NOT COALESCE(was ->> name ~ '^v[12]:' AND is_now ->> name ~ '^v[12]:', false) THEN
            RAISE EXCEPTION 'AUDIT_INVENTORY_ADDED_ONLY: % is only added to', TG_TABLE_NAME USING ERRCODE = 'P0001';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryLedgerBalance"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only('ledgerDifferenceNote');
CREATE TRIGGER audit_inventory_added_only BEFORE UPDATE ON "AuditInventoryLedgerBalanceList"
    FOR EACH ROW EXECUTE FUNCTION audit_inventory_added_only();

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['AuditInventoryLedgerBalance', 'AuditInventoryLedgerBalanceList'] LOOP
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
