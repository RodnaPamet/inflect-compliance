-- Inflect Business P25.3f: a supplier's bill is matched first when its supplier
-- has an open purchase order (owner decision, 2026-12-22). Any other bill posts
-- as it did, and a workspace with no purchase orders meets nothing here.
--
-- Added: the one read of what an open order is; a person's statement that a
-- bill is not for goods on an order; the triggers that refuse the posting; and
-- the lock an order takes when it opens, so that it is judged before a posting
-- or after it and never beside it.

-- ─── An open order ─────────────────────────────────────────────────────────
-- Approved, and with goods still expected on it, or goods received and kept
-- that no settled match has billed yet (a closed order may have those). The
-- usecase and the trigger below both read this. Both quantities are in the
-- item's base unit. VOLATILE: called after a lock, it sees what committed
-- before the lock was given.
CREATE OR REPLACE FUNCTION erp_open_purchase_orders(p_tenant text, p_suppliers text[])
RETURNS TABLE ("id" text, "orderNumber" integer, "supplierId" text, "currency" text, "status" text, "goodsUnbilled" boolean)
LANGUAGE sql VOLATILE AS $$
    SELECT o."id", o."orderNumber", o."supplierId", o."currency", o."status"::text, o.unbilled
      FROM (SELECT po."id", po."orderNumber", po."supplierId", po."currency", po."status",
                   EXISTS (SELECT 1 FROM "ErpPurchaseOrderLine" ol
                            WHERE ol."tenantId" = po."tenantId" AND ol."orderId" = po."id" AND ol."revision" = po."revision"
                              AND ol."receivedQuantity" - ol."returnedQuantity" > (
                                  SELECT COALESCE(sum(ml."billedQuantity"), 0)
                                    FROM "ErpBillMatch" m
                                    JOIN "ErpBillMatchLine" ml ON ml."tenantId" = m."tenantId" AND ml."matchId" = m."id"
                                   WHERE m."tenantId" = po."tenantId" AND m."purchaseOrderId" = po."id" AND m."live"
                                     AND m."state" IN ('MATCHED', 'WITHIN_TOLERANCE', 'ACCEPTED')
                                     AND ml."purchaseOrderLineId" = ol."id")) AS unbilled
              FROM "ErpPurchaseOrder" po
             WHERE po."tenantId" = p_tenant AND po."supplierId" = ANY (p_suppliers)
               AND po."status" IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED')) o
     WHERE o."status" IN ('APPROVED', 'PARTIALLY_RECEIVED') OR o.unbilled;
$$;

-- ─── Not for goods on an order ─────────────────────────────────────────────
CREATE TABLE "ErpBillOrderStatement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "orderStatementNote" TEXT,
    "statedByUserId" TEXT NOT NULL,
    "confirmedByUserId" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBillOrderStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpBillOrderStatement_tenantId_id_key" ON "ErpBillOrderStatement"("tenantId", "id");
CREATE UNIQUE INDEX "ErpBillOrderStatement_tenantId_billId_key" ON "ErpBillOrderStatement"("tenantId", "billId");
CREATE UNIQUE INDEX "ErpBillOrderStatement_tenantId_commandId_key" ON "ErpBillOrderStatement"("tenantId", "commandId");
CREATE INDEX "ErpBillOrderStatement_tenantId_createdAt_idx" ON "ErpBillOrderStatement"("tenantId", "createdAt");
ALTER TABLE "ErpBillOrderStatement" ADD CONSTRAINT "ErpBillOrderStatement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpBillOrderStatement" ADD CONSTRAINT "ErpBillOrderStatement_shape"
    CHECK ("reasonCode" IN ('SERVICE', 'RENT_OR_UTILITIES', 'GOODS_NOT_ORDERED', 'OTHER')
       -- OTHER says what it means, and nothing else carries words.
       AND (("reasonCode" = 'OTHER') = ("orderStatementNote" IS NOT NULL))
       AND ("orderStatementNote" IS NULL OR char_length("orderStatementNote") >= 1)
       AND (("confirmedByUserId" IS NULL) = ("confirmedAt" IS NULL))
       AND ("confirmedByUserId" IS NULL OR "reasonCode" IN ('GOODS_NOT_ORDERED', 'OTHER'))
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "version" >= 1);

-- The second person: whoever confirms a statement did not make it.
ALTER TABLE "ErpBillOrderStatement" ADD CONSTRAINT "ErpBillOrderStatement_second_person"
    CHECK ("confirmedByUserId" IS NULL OR "confirmedByUserId" <> "statedByUserId");

-- Made about an approved bill nobody posted or matched, then confirmed at most
-- once under the same conditions. What it says never changes; a key rotation
-- may wrap its words again.
CREATE OR REPLACE FUNCTION erp_bill_order_statement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    bill record;
    deciding text[] := ARRAY['confirmedByUserId', 'confirmedAt', 'version'];
BEGIN
    IF TG_OP = 'UPDATE' AND NEW."orderStatementNote" IS DISTINCT FROM OLD."orderStatementNote" THEN
        IF (to_jsonb(NEW) - 'orderStatementNote') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'orderStatementNote')
           AND OLD."orderStatementNote" ~ '^v[12]:'
           AND (NEW."orderStatementNote" ~ '^v2:' OR (OLD."orderStatementNote" ~ '^v1:' AND NEW."orderStatementNote" ~ '^v1:')) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'ERP_BILL_STATEMENT_FIXED: what a statement says never changes';
    END IF;
    -- Held until this commits: a posting or a match of the bill waits, or was here first.
    SELECT "status" INTO bill FROM "ErpSupplierBill" WHERE "id" = NEW."billId" AND "tenantId" = NEW."tenantId" FOR UPDATE;
    IF NOT FOUND OR bill."status" <> 'APPROVED' OR erp_supplier_bill_is_posted(NEW."tenantId", NEW."billId") THEN
        RAISE EXCEPTION 'ERP_BILL_STATEMENT_FIXED: a statement is about an approved bill that is not posted';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpBillMatch" m WHERE m."tenantId" = NEW."tenantId" AND m."billId" = NEW."billId") THEN
        RAISE EXCEPTION 'ERP_BILL_STATEMENT_FIXED: a bill compared with an order is decided by its match';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."confirmedByUserId" IS NOT NULL OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BILL_STATEMENT_FIXED: a statement is written unconfirmed';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - deciding) IS DISTINCT FROM (to_jsonb(OLD) - deciding)
       OR OLD."confirmedByUserId" IS NOT NULL OR NEW."confirmedByUserId" IS NULL OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BILL_STATEMENT_FIXED: a statement is confirmed once and never changes';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_order_statement_guard ON "ErpBillOrderStatement";
CREATE TRIGGER erp_bill_order_statement_guard BEFORE INSERT OR UPDATE ON "ErpBillOrderStatement"
    FOR EACH ROW EXECUTE FUNCTION erp_bill_order_statement_guard();

-- ─── An order opens before a posting, or after it ──────────────────────────
-- One lock per supplier, taken by a posting before it asks and by whatever
-- opens an order: its approval, goods sent back from an order that was
-- complete, a corrected return on one that was complete or closed. It is the
-- last lock each of them takes.
CREATE OR REPLACE FUNCTION erp_lock_supplier_orders(p_tenant text, p_supplier text) RETURNS void
LANGUAGE sql VOLATILE AS $$
    SELECT pg_advisory_xact_lock(hashtext('erp-supplier-orders:' || p_tenant || ':' || p_supplier));
$$;

CREATE OR REPLACE FUNCTION erp_purchase_order_opens() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM erp_lock_supplier_orders(NEW."tenantId", NEW."supplierId");
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchase_order_opens ON "ErpPurchaseOrder";
CREATE TRIGGER erp_purchase_order_opens AFTER UPDATE OF "status" ON "ErpPurchaseOrder"
    FOR EACH ROW WHEN (NEW."status" IN ('APPROVED', 'PARTIALLY_RECEIVED') AND OLD."status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED'))
    EXECUTE FUNCTION erp_purchase_order_opens();

CREATE OR REPLACE FUNCTION erp_purchase_order_line_opens() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    supplier text;
BEGIN
    -- An order goods are still expected on is open already.
    SELECT "supplierId" INTO supplier FROM "ErpPurchaseOrder"
     WHERE "id" = NEW."orderId" AND "tenantId" = NEW."tenantId" AND "status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED');
    IF FOUND THEN
        PERFORM erp_lock_supplier_orders(NEW."tenantId", supplier);
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_purchase_order_line_opens ON "ErpPurchaseOrderLine";
CREATE TRIGGER erp_purchase_order_line_opens AFTER UPDATE OF "receivedQuantity", "returnedQuantity" ON "ErpPurchaseOrderLine"
    FOR EACH ROW WHEN (NEW."receivedQuantity" - NEW."returnedQuantity" > OLD."receivedQuantity" - OLD."returnedQuantity")
    EXECUTE FUNCTION erp_purchase_order_line_opens();

-- ─── A bill that needs a match does not post ───────────────────────────────
-- Asked where a held match is asked: when a journal is written for the bill,
-- and when the bill gains one. A bill already in the ledger is not asked
-- again, so its stamp is never refused for an order approved since.
CREATE OR REPLACE FUNCTION erp_bill_needs_match_refuses_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    bill_id text := CASE WHEN TG_TABLE_NAME = 'ErpSourceEvent' THEN to_jsonb(NEW) ->> 'sourceId' ELSE NEW."id" END;
    bill record;
BEGIN
    IF erp_supplier_bill_is_posted(NEW."tenantId", bill_id) THEN
        RETURN NEW;
    END IF;
    SELECT "supplierId", "currency" INTO bill FROM "ErpSupplierBill" WHERE "id" = bill_id AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    PERFORM erp_lock_supplier_orders(NEW."tenantId", bill."supplierId");
    IF EXISTS (SELECT 1 FROM erp_open_purchase_orders(NEW."tenantId", ARRAY[bill."supplierId"]) o WHERE o."currency" = bill."currency")
       AND NOT EXISTS (SELECT 1 FROM "ErpBillMatch" m
                        WHERE m."tenantId" = NEW."tenantId" AND m."billId" = bill_id AND m."live" AND m."state" IN ('MATCHED', 'WITHIN_TOLERANCE', 'ACCEPTED'))
       AND NOT EXISTS (SELECT 1 FROM "ErpBillOrderStatement" s
                        WHERE s."tenantId" = NEW."tenantId" AND s."billId" = bill_id
                          AND (s."reasonCode" IN ('SERVICE', 'RENT_OR_UTILITIES') OR s."confirmedByUserId" IS NOT NULL)) THEN
        RAISE EXCEPTION 'ERP_BILL_NEEDS_MATCH: the bill''s supplier has an open purchase order';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_needs_match_posting ON "ErpSupplierBill";
CREATE TRIGGER erp_bill_needs_match_posting BEFORE UPDATE OF "journalId" ON "ErpSupplierBill"
    FOR EACH ROW WHEN (OLD."journalId" IS NULL AND NEW."journalId" IS NOT NULL)
    EXECUTE FUNCTION erp_bill_needs_match_refuses_posting();
DROP TRIGGER IF EXISTS erp_bill_needs_match_journal ON "ErpSourceEvent";
CREATE TRIGGER erp_bill_needs_match_journal BEFORE INSERT ON "ErpSourceEvent"
    FOR EACH ROW WHEN (NEW."sourceSystem" = 'ERP_BILLS')
    EXECUTE FUNCTION erp_bill_needs_match_refuses_posting();

-- An accounting record: the application deletes none. A tenant purge retains it.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBillOrderStatement" TO app_user;
        REVOKE DELETE ON "ErpBillOrderStatement" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBillOrderStatement']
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
