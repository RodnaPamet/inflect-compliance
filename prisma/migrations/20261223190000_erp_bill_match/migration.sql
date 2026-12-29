-- Inflect Business P25.3b: a supplier's bill matched to its purchase order and what came in on it.
-- A bill whose match is blocked or disputed does not post until a second person accepts it.

-- CreateEnum
CREATE TYPE "ErpBillMatchState" AS ENUM ('MATCHED', 'WITHIN_TOLERANCE', 'BLOCKED', 'ACCEPTED', 'DISPUTED');

-- CreateTable
CREATE TABLE "ErpBillMatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "live" BOOLEAN NOT NULL DEFAULT true,
    "state" "ErpBillMatchState" NOT NULL,
    "flags" TEXT[],
    "currency" TEXT NOT NULL,
    "billNetMinor" INTEGER NOT NULL,
    "matchedNetMinor" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "quantityToleranceBp" INTEGER NOT NULL,
    "priceToleranceBp" INTEGER NOT NULL,
    "amountToleranceMinor" INTEGER NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "reviewTaskId" TEXT,
    "proposedByUserId" TEXT NOT NULL,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBillMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBillMatchLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "purchaseOrderLineId" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "billedQuantityText" TEXT NOT NULL,
    "billedQuantity" DECIMAL(20,6) NOT NULL,
    "billedNetMinor" INTEGER NOT NULL,
    "expectedNetMinor" INTEGER NOT NULL,
    "orderedQuantity" DECIMAL(20,6) NOT NULL,
    "receivedQuantity" DECIMAL(20,6) NOT NULL,
    "alreadyBilledQuantity" DECIMAL(20,6) NOT NULL,
    "flags" TEXT[],

    CONSTRAINT "ErpBillMatchLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpBillMatch_tenantId_live_state_createdAt_idx" ON "ErpBillMatch"("tenantId", "live", "state", "createdAt");

-- CreateIndex
CREATE INDEX "ErpBillMatch_tenantId_purchaseOrderId_createdAt_idx" ON "ErpBillMatch"("tenantId", "purchaseOrderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBillMatch_tenantId_id_key" ON "ErpBillMatch"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBillMatch_tenantId_billId_revision_key" ON "ErpBillMatch"("tenantId", "billId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBillMatch_tenantId_commandId_key" ON "ErpBillMatch"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpBillMatchLine_tenantId_purchaseOrderLineId_idx" ON "ErpBillMatchLine"("tenantId", "purchaseOrderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBillMatchLine_tenantId_matchId_purchaseOrderLineId_key" ON "ErpBillMatchLine"("tenantId", "matchId", "purchaseOrderLineId");

-- AddForeignKey
ALTER TABLE "ErpBillMatch" ADD CONSTRAINT "ErpBillMatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBillMatchLine" ADD CONSTRAINT "ErpBillMatchLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBillMatchLine" ADD CONSTRAINT "ErpBillMatchLine_tenantId_matchId_fkey" FOREIGN KEY ("tenantId", "matchId") REFERENCES "ErpBillMatch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One match decides a bill at a time; the ones it replaced stay.
CREATE UNIQUE INDEX "ErpBillMatch_live_bill_key" ON "ErpBillMatch"("tenantId", "billId") WHERE "live";

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Every column that may be NULL is asked for by name: a CHECK admits NULL.
ALTER TABLE "ErpBillMatch" ADD CONSTRAINT "ErpBillMatch_shape"
    CHECK ("revision" >= 1 AND "version" >= 1
       AND "currency" ~ '^[A-Z]{3}$'
       AND "billNetMinor" BETWEEN 0 AND 2000000000
       AND "matchedNetMinor" BETWEEN 0 AND 2000000000
       AND "lineCount" BETWEEN 1 AND 100
       AND "quantityToleranceBp" BETWEEN 0 AND 10000
       AND "priceToleranceBp" BETWEEN 0 AND 10000
       AND "amountToleranceMinor" BETWEEN 0 AND 2000000000
       AND "policyVersion" >= 0
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "flags" IS NOT NULL
       AND "flags" <@ ARRAY['QUANTITY', 'PRICE', 'AMOUNT', 'PRIOR_DISPUTE']::text[]
       -- Nothing flagged passes by itself, and nothing passes for more than the tolerance.
       AND ("state" NOT IN ('MATCHED', 'WITHIN_TOLERANCE')
            OR (cardinality("flags") = 0 AND abs("billNetMinor" - "matchedNetMinor") <= "amountToleranceMinor"))
       AND ("state" <> 'MATCHED' OR "billNetMinor" = "matchedNetMinor")
       AND ("state" <> 'BLOCKED' OR cardinality("flags") > 0)
       AND ("state" <> 'BLOCKED' OR "reviewTaskId" IS NOT NULL)
       -- A decision names who, when and why; nothing else carries one.
       AND (("state" IN ('ACCEPTED', 'DISPUTED')) = ("reviewedByUserId" IS NOT NULL))
       AND (("reviewedByUserId" IS NULL) = ("reviewedAt" IS NULL))
       AND (("reviewedByUserId" IS NULL) = ("reviewCode" IS NULL))
       AND ("state" <> 'ACCEPTED' OR "reviewCode" IN ('QUANTITY_AGREED', 'PRICE_AGREED', 'CHARGE_AGREED', 'SUPPLIER_CREDIT_AGREED', 'OTHER'))
       AND ("state" <> 'DISPUTED' OR "reviewCode" IN ('QUANTITY_WRONG', 'PRICE_WRONG', 'CHARGE_WRONG', 'GOODS_FAULTY', 'NOT_ORDERED', 'OTHER')));

-- The second person: whoever accepts a match did not propose it.
ALTER TABLE "ErpBillMatch" ADD CONSTRAINT "ErpBillMatch_second_person"
    CHECK ("state" <> 'ACCEPTED' OR ("reviewedByUserId" IS NOT NULL AND "reviewedByUserId" <> "proposedByUserId"));

ALTER TABLE "ErpBillMatchLine" ADD CONSTRAINT "ErpBillMatchLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 100
       AND char_length("unitCode") BETWEEN 1 AND 20
       AND "billedQuantityText" ~ '^[0-9]{1,14}(\.[0-9]{1,6})?$'
       AND "billedQuantity" > 0
       AND "billedNetMinor" BETWEEN 0 AND 2000000000
       AND "expectedNetMinor" BETWEEN 0 AND 2000000000
       AND "orderedQuantity" > 0
       AND "receivedQuantity" >= 0
       AND "alreadyBilledQuantity" >= 0
       AND "flags" IS NOT NULL
       AND "flags" <@ ARRAY['QUANTITY', 'PRICE']::text[]);

-- ─── Whether a bill is already in the ledger ───────────────────────────────
-- A posting writes its journal before it stamps the bill (P16.3), so a journal
-- that is not discarded is a posting too.
CREATE OR REPLACE FUNCTION erp_supplier_bill_is_posted(p_tenant text, p_bill text) RETURNS boolean
LANGUAGE sql VOLATILE AS $$
    SELECT EXISTS (SELECT 1 FROM "ErpSupplierBill" b WHERE b."tenantId" = p_tenant AND b."id" = p_bill AND b."journalId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "ErpSourceEvent" e JOIN "ErpJournal" j ON j."id" = e."journalId"
                    WHERE e."tenantId" = p_tenant AND e."sourceSystem" = 'ERP_BILLS' AND e."sourceId" = p_bill AND j."status" <> 'DISCARDED');
$$;

-- ─── A match's life ────────────────────────────────────────────────────────
-- Proposed about an approved bill nobody posted yet and an approved order of
-- the same supplier and currency, under the tolerances in force; then decided,
-- or replaced by the bill's next match. What it says never changes. A dispute
-- ends only with an acceptance: a match that replaces a disputed one is held.
CREATE OR REPLACE FUNCTION erp_bill_match_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    bill record;
    po record;
    prior record;
    rules record;
    moving text[] := ARRAY['live', 'state', 'reviewTaskId', 'reviewedByUserId', 'reviewedAt', 'reviewCode', 'version'];
BEGIN
    -- Held until this commits: a posting of the bill waits, or was here first.
    SELECT "supplierId", "status", "currency", "netMinor" INTO bill
      FROM "ErpSupplierBill" WHERE "id" = NEW."billId" AND "tenantId" = NEW."tenantId" FOR UPDATE;
    IF NOT FOUND OR bill."status" <> 'APPROVED' THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: only an approved bill of this workspace is matched';
    END IF;
    IF erp_supplier_bill_is_posted(NEW."tenantId", NEW."billId") THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a posted bill''s match never changes';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NOT NEW."live" OR NEW."version" <> 1 OR NEW."state" NOT IN ('MATCHED', 'WITHIN_TOLERANCE', 'BLOCKED') THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match is written undecided';
        END IF;
        -- One match of an order at a time, and none beside a delivery on it.
        SELECT "supplierId", "currency", "status" INTO po
          FROM "ErpPurchaseOrder" WHERE "id" = NEW."purchaseOrderId" AND "tenantId" = NEW."tenantId" FOR UPDATE;
        IF NOT FOUND OR po."status" NOT IN ('APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED') THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a bill is matched to an approved order';
        END IF;
        IF po."supplierId" <> bill."supplierId" OR po."currency" <> bill."currency"
           OR NEW."currency" <> bill."currency" OR NEW."billNetMinor" <> bill."netMinor" THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: the bill and the order are not one supplier''s in one currency';
        END IF;
        SELECT "quantityToleranceBp" AS q, "priceToleranceBp" AS p, "amountToleranceMinor" AS a, "version" AS v INTO rules
          FROM "ErpPurchasingPolicy" WHERE "tenantId" = NEW."tenantId";
        IF NEW."quantityToleranceBp" <> COALESCE(rules.q, 0) OR NEW."priceToleranceBp" <> COALESCE(rules.p, 0)
           OR NEW."amountToleranceMinor" <> COALESCE(rules.a, 0) OR NEW."policyVersion" <> COALESCE(rules.v, 0) THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match is judged under the tolerances in force';
        END IF;
        SELECT "revision", "state", "flags" INTO prior
          FROM "ErpBillMatch" WHERE "tenantId" = NEW."tenantId" AND "billId" = NEW."billId" ORDER BY "revision" DESC LIMIT 1;
        IF NEW."revision" <> COALESCE(prior."revision", 0) + 1 THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a bill''s matches are numbered in turn';
        END IF;
        IF (prior."state" = 'DISPUTED' OR 'PRIOR_DISPUTE' = ANY (prior."flags")) AND NOT ('PRIOR_DISPUTE' = ANY (NEW."flags")) THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a dispute ends when a second person accepts it';
        END IF;
        RETURN NEW;
    END IF;

    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: what a match says never changes';
    END IF;
    IF NOT OLD."live" THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a replaced match never changes';
    END IF;
    IF NOT NEW."live" THEN
        IF OLD."state" = 'ACCEPTED' OR (to_jsonb(NEW) - 'live' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'live' - 'version') THEN
            RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: an accepted match is disputed before it is replaced';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT ((NEW."state" = 'ACCEPTED' AND OLD."state" IN ('BLOCKED', 'DISPUTED'))
         OR (NEW."state" = 'DISPUTED' AND OLD."state" <> 'DISPUTED')) THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a held match is accepted, and any match is disputed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_match_guard ON "ErpBillMatch";
CREATE TRIGGER erp_bill_match_guard BEFORE INSERT OR UPDATE ON "ErpBillMatch"
    FOR EACH ROW EXECUTE FUNCTION erp_bill_match_guard();

-- ─── What a match says about each order line ───────────────────────────────
-- Written once, with its match. The ordered, received and already billed
-- quantities are what the database holds, so a receipt cannot be billed twice
-- by a match that says otherwise; and a match that is not blocked is within
-- its tolerances here too, whatever wrote it.
CREATE OR REPLACE FUNCTION erp_bill_match_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m record;
    l record;
    already numeric;
    fair numeric;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match line is written once';
    END IF;
    SELECT * INTO m FROM "ErpBillMatch" WHERE "id" = NEW."matchId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND OR NOT m."live" OR m."version" <> 1 THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match line is written with its match';
    END IF;
    IF (SELECT count(*) FROM "ErpBillMatchLine" w WHERE w."tenantId" = NEW."tenantId" AND w."matchId" = NEW."matchId") >= m."lineCount" THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match has the lines it was written with';
    END IF;
    SELECT ol.* INTO l FROM "ErpPurchaseOrderLine" ol
      JOIN "ErpPurchaseOrder" o ON o."id" = ol."orderId" AND o."tenantId" = ol."tenantId"
     WHERE ol."id" = NEW."purchaseOrderLineId" AND ol."tenantId" = NEW."tenantId"
       AND o."id" = m."purchaseOrderId" AND ol."revision" = o."revision";
    IF NOT FOUND OR l."lineNo" <> NEW."lineNo" OR l."unitCode" <> NEW."unitCode" THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match line names a line of its order';
    END IF;
    SELECT COALESCE(sum(x."billedQuantity"), 0) INTO already
      FROM "ErpBillMatchLine" x JOIN "ErpBillMatch" xm ON xm."id" = x."matchId" AND xm."tenantId" = x."tenantId"
     WHERE x."tenantId" = NEW."tenantId" AND x."purchaseOrderLineId" = l."id" AND xm."live" AND xm."id" <> m."id";
    fair := round(NEW."billedQuantityText"::numeric * l."unitPrice"::numeric * 100);
    IF NEW."orderedQuantity" <> l."baseQuantity"
       OR NEW."receivedQuantity" <> l."receivedQuantity" - l."returnedQuantity"
       OR NEW."alreadyBilledQuantity" <> already
       OR NEW."expectedNetMinor" <> fair
       OR NEW."billedQuantity" * l."quantityText"::numeric <> NEW."billedQuantityText"::numeric * l."baseQuantity" THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match line says what was ordered, received and billed';
    END IF;
    IF m."state" <> 'BLOCKED' AND (cardinality(NEW."flags") > 0
       OR NEW."billedQuantity" + already > trunc(NEW."receivedQuantity" * (10000 + m."quantityToleranceBp") / 10000, 6)
       OR abs(NEW."billedNetMinor" - fair) * 10000 > fair * m."priceToleranceBp") THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match over its tolerances is blocked';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_match_line_guard ON "ErpBillMatchLine";
CREATE TRIGGER erp_bill_match_line_guard BEFORE INSERT OR UPDATE ON "ErpBillMatchLine"
    FOR EACH ROW EXECUTE FUNCTION erp_bill_match_line_guard();

-- A match says how many lines it has and what they come to.
CREATE OR REPLACE FUNCTION erp_bill_match_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    t record;
BEGIN
    SELECT count(*) AS n, COALESCE(sum("billedNetMinor"), 0) AS net INTO t
      FROM "ErpBillMatchLine" WHERE "tenantId" = NEW."tenantId" AND "matchId" = NEW."id";
    IF t.n <> NEW."lineCount" OR t.net <> NEW."matchedNetMinor" THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_FIXED: a match is written with all its lines';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_match_complete ON "ErpBillMatch";
CREATE CONSTRAINT TRIGGER erp_bill_match_complete AFTER INSERT ON "ErpBillMatch"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_bill_match_complete();

-- ─── A held bill does not post ─────────────────────────────────────────────
-- Asked when the bill gains its journal, and when a journal is written for it.
CREATE OR REPLACE FUNCTION erp_bill_match_holds_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    bill text := CASE WHEN TG_TABLE_NAME = 'ErpSourceEvent' THEN to_jsonb(NEW) ->> 'sourceId' ELSE NEW."id" END;
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpBillMatch" m
                WHERE m."tenantId" = NEW."tenantId" AND m."billId" = bill AND m."live" AND m."state" IN ('BLOCKED', 'DISPUTED')) THEN
        RAISE EXCEPTION 'ERP_BILL_MATCH_HOLDS: the bill waits for a review of its match';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bill_match_holds_posting ON "ErpSupplierBill";
CREATE TRIGGER erp_bill_match_holds_posting BEFORE UPDATE OF "journalId" ON "ErpSupplierBill"
    FOR EACH ROW WHEN (OLD."journalId" IS NULL AND NEW."journalId" IS NOT NULL)
    EXECUTE FUNCTION erp_bill_match_holds_posting();
DROP TRIGGER IF EXISTS erp_bill_match_holds_journal ON "ErpSourceEvent";
CREATE TRIGGER erp_bill_match_holds_journal BEFORE INSERT ON "ErpSourceEvent"
    FOR EACH ROW WHEN (NEW."sourceSystem" = 'ERP_BILLS')
    EXECUTE FUNCTION erp_bill_match_holds_posting();

-- Accounting records: the application deletes none. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBillMatch", "ErpBillMatchLine" TO app_user;
        REVOKE DELETE ON "ErpBillMatch", "ErpBillMatchLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBillMatch', 'ErpBillMatchLine']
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
