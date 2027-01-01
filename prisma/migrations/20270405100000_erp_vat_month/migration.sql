-- What a VAT month needs besides the return: the invoice layout the VAT Act
-- lists, the euro amount of a foreign bill, and the self-charge protocol.

-- ─── Sales documents ───────────────────────────────────────────────────────
-- Layout 2 states addresses, quantities, unit prices and grounds. From 1 July
-- 2028 an invoice has ten days instead of five (ЗДДС чл. 113 ал. 4, ДВ
-- 110/2026 § 32); a note keeps five (чл. 115 ал. 2). NOT VALID then VALIDATE,
-- so the check never holds the table while it reads the rows.
ALTER TABLE "ErpSalesDocument" DROP CONSTRAINT "ErpSalesDocument_shape";
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_shape"
    CHECK ("currency" ~ '^[A-Z]{3}$'
       AND "netMinor" BETWEEN 0 AND 2000000000
       AND "vatMinor" BETWEEN 0 AND 2000000000
       AND "grossMinor" = "netMinor" + "vatMinor"
       AND "grossMinor" >= 1
       AND ("vatRegistered" OR "vatMinor" = 0)
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "artifactRevision" IN (1, 2)
       AND ("artifactSha256" IS NULL OR "artifactSha256" ~ '^[0-9a-f]{64}$')
       AND "issueDay" >= "taxPointDay"
       AND "issueDay" <= "taxPointDay" + CASE WHEN "kind" = 'INVOICE' AND "taxPointDay" >= DATE '2028-07-01' THEN 10 ELSE 5 END
       AND (("kind" = 'CREDIT_NOTE') = ("dueDay" IS NULL))
       AND ("dueDay" IS NULL OR ("dueDay" >= "issueDay" AND "dueDay" <= "issueDay" + 365))
       AND (("kind" = 'INVOICE') = ("routedSourceId" IS NOT NULL))
       AND (("kind" = 'INVOICE') = ("relatesToDocumentId" IS NULL))
       AND (("kind" = 'INVOICE') = ("noteReason" IS NULL))
       AND ("kind" = 'INVOICE' OR NOT "advance")
       AND (("status" = 'HELD') = ("number" IS NULL))
       AND (("status" = 'HELD') = ("holdCode" IS NOT NULL))
       AND (("status" = 'HELD') = ("issuedAt" IS NULL))
       AND (("number" IS NULL) = ("documentNumber" IS NULL))
       AND ("number" IS NULL OR ("number" >= 1 AND "documentNumber" ~ '^[A-Z0-9]{10}$'))
       AND (("status" = 'VOIDED') = ("voidedAt" IS NOT NULL AND "voidCode" IS NOT NULL))
       AND ("journalId" IS NULL OR "status" = 'ISSUED')
       AND (("fiscalTreatment" = 'NO_RECEIPT') = ("paymentChannel" IN ('BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER')))
       AND ("status" = 'HELD' OR "fiscalTreatment" = 'NO_RECEIPT')
       AND ("outletRef" IS NULL OR char_length("outletRef") BETWEEN 1 AND 60)
       AND "version" >= 1) NOT VALID;
ALTER TABLE "ErpSalesDocument" VALIDATE CONSTRAINT "ErpSalesDocument_shape";

-- ─── Supplier bills ────────────────────────────────────────────────────────
-- A bill in another currency states how many of its units one euro was, and
-- the day of that rate (ЗДДС чл. 26 ал. 6). Both or neither; only with the
-- approval that confirms them. The bill guard freezes them with the rest.
ALTER TABLE "ErpSupplierBill" ADD COLUMN "eurRate" TEXT, ADD COLUMN "eurRateDay" DATE;
ALTER TABLE "ErpSupplierBill" ADD CONSTRAINT "ErpSupplierBill_eur_rate_shape"
    CHECK (("eurRate" IS NULL) = ("eurRateDay" IS NULL)
       AND ("eurRate" IS NULL OR ("status" = 'APPROVED' AND "currency" IS NOT NULL AND "currency" NOT IN ('EUR', 'BGN')
            AND "eurRate" ~ '^(0|[1-9][0-9]{0,8})([.][0-9]{1,6})?$' AND "eurRate" ~ '[1-9]'
            AND "eurRateDay" <= "documentDay" + 31)));

-- ─── Self-charge protocols ─────────────────────────────────────────────────
CREATE TABLE "ErpSelfChargeProtocol" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "seriesPrefix" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "documentNumber" TEXT NOT NULL,
    "taxPointDay" DATE NOT NULL,
    "protocolDay" DATE NOT NULL,
    "groundCode" TEXT NOT NULL,
    "chargedRateBp" INTEGER NOT NULL,
    "supplierJson" JSONB NOT NULL,
    "bookJson" JSONB NOT NULL,
    "billJson" JSONB NOT NULL,
    "supplyLabel" TEXT NOT NULL,
    "baseMinor" INTEGER NOT NULL,
    "vatMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "protocolStatus" TEXT NOT NULL DEFAULT 'ISSUED',
    "voidCode" TEXT,
    "voidedByUserId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSelfChargeProtocol_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpSelfChargeProtocol_tenantId_bookId_protocolDay_idx" ON "ErpSelfChargeProtocol"("tenantId", "bookId", "protocolDay");

-- CreateIndex
CREATE INDEX "ErpSelfChargeProtocol_tenantId_billId_idx" ON "ErpSelfChargeProtocol"("tenantId", "billId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpSelfChargeProtocol_tenantId_commandId_key" ON "ErpSelfChargeProtocol"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "ErpSelfChargeProtocol" ADD CONSTRAINT "ErpSelfChargeProtocol_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A number once given stays with its protocol; a bill has one live protocol.
CREATE UNIQUE INDEX "ErpSelfChargeProtocol_bookId_number_key" ON "ErpSelfChargeProtocol"("bookId", "number");
CREATE UNIQUE INDEX "ErpSelfChargeProtocol_live_bill_key" ON "ErpSelfChargeProtocol"("billId") WHERE "protocolStatus" = 'ISSUED';

ALTER TABLE "ErpSelfChargeProtocol" ADD CONSTRAINT "ErpSelfChargeProtocol_shape"
    CHECK ("documentNumber" ~ '^[0-9]{10}$'
       AND "seriesPrefix" ~ '^[0-9]{0,9}$'
       AND "number" >= 1
       AND "protocolDay" >= "taxPointDay" AND "protocolDay" <= "taxPointDay" + 15
       AND "groundCode" IN ('SERVICE_FROM_EU', 'SERVICE_FROM_OUTSIDE_EU', 'GOODS_FROM_EU')
       AND "chargedRateBp" IN (2000, 900)
       AND char_length("supplyLabel") BETWEEN 1 AND 200
       AND "currency" ~ '^[A-Z]{3}$'
       AND "baseMinor" BETWEEN 1 AND 2000000000
       AND "vatMinor" BETWEEN 0 AND 2000000000
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND char_length("commandId") BETWEEN 8 AND 200
       AND "protocolStatus" IN ('ISSUED', 'VOIDED')
       AND (("protocolStatus" = 'VOIDED') = ("voidCode" IS NOT NULL AND "voidedAt" IS NOT NULL AND "voidedByUserId" IS NOT NULL))
       AND ("protocolStatus" = 'VOIDED' OR ("voidCode" IS NULL AND "voidedAt" IS NULL AND "voidedByUserId" IS NULL))
       AND ("voidCode" IS NULL OR "voidCode" IN ('ISSUED_IN_ERROR', 'SUPPLY_CANCELLED'))
       AND "version" >= 1);

-- What a protocol says never changes; an ISSUED one is VOIDED once. Its bill
-- is an approved one of the same book.
CREATE OR REPLACE FUNCTION erp_self_charge_protocol_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['protocolStatus', 'voidCode', 'voidedByUserId', 'voidedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."protocolStatus" <> 'ISSUED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PROTOCOL_FIXED: a protocol is written issued';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpSupplierBill" b
                        WHERE b."id" = NEW."billId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId" AND b."status" = 'APPROVED') THEN
            RAISE EXCEPTION 'ERP_PROTOCOL_FIXED: a protocol is about an approved bill of its book';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_PROTOCOL_FIXED: what a protocol says never changes';
    END IF;
    IF OLD."protocolStatus" <> 'ISSUED' OR NEW."protocolStatus" <> 'VOIDED' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PROTOCOL_FIXED: an issued protocol is voided once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_self_charge_protocol_guard ON "ErpSelfChargeProtocol";
CREATE TRIGGER erp_self_charge_protocol_guard BEFORE INSERT OR UPDATE ON "ErpSelfChargeProtocol"
    FOR EACH ROW EXECUTE FUNCTION erp_self_charge_protocol_guard();

-- Statutory records: the application deletes none. A tenant purge retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpSelfChargeProtocol" TO app_user;
        REVOKE DELETE ON "ErpSelfChargeProtocol" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpSelfChargeProtocol']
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
