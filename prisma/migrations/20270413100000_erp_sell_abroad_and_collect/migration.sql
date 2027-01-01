-- Selling abroad and collecting (Inflect Business P31).
-- Every new column is nullable and means "not recorded" on the rows that
-- exist, so a build from before this one reads and writes them as it did.
SET lock_timeout = '5s';

-- ─── An invoice in another currency ───────────────────────────────────────
-- The document keeps its own currency; its tax and its journal are in euro at
-- the rate the seller used on the day the tax fell due.
ALTER TABLE "ErpSalesDocument" ADD COLUMN "eurRate" TEXT, ADD COLUMN "eurRateDay" DATE, ADD COLUMN "eurRateSource" TEXT;
ALTER TABLE "ErpSalesDocument" ADD CONSTRAINT "ErpSalesDocument_eur_rate_shape"
    CHECK (("eurRate" IS NULL) = ("eurRateDay" IS NULL) AND ("eurRate" IS NULL) = ("eurRateSource" IS NULL)
       AND ("eurRate" IS NULL OR ("currency" NOT IN ('EUR', 'BGN')
            AND "eurRate" ~ '^(0|[1-9][0-9]{0,8})([.][0-9]{1,6})?$' AND "eurRate" ~ '[1-9]'
            AND "eurRateSource" IN ('ECB', 'TYPED')
            AND "eurRateDay" <= "taxPointDay"))) NOT VALID;
ALTER TABLE "ErpSalesDocument" VALIDATE CONSTRAINT "ErpSalesDocument_eur_rate_shape";

-- ─── What the decision on a sale to an EU business rested on ─────────────
ALTER TABLE "ErpTaxEntry" ADD COLUMN "numberStanding" TEXT, ADD COLUMN "numberProofRef" TEXT;
ALTER TABLE "ErpTaxEntry" ADD CONSTRAINT "ErpTaxEntry_number_standing_shape"
    CHECK (("numberStanding" IS NULL AND "numberProofRef" IS NULL)
        OR ("numberStanding" IS NOT NULL AND "numberStanding" IN ('VALID', 'INVALID', 'UNKNOWN', 'NONE')
            AND "register" = 'SALES')) NOT VALID;
ALTER TABLE "ErpTaxEntry" VALIDATE CONSTRAINT "ErpTaxEntry_number_standing_shape";

-- ─── A reminder somebody read first ───────────────────────────────────────
ALTER TABLE "ErpDueReminder" ADD COLUMN "reviewedByUserId" TEXT, ADD COLUMN "reviewHash" TEXT,
    ADD COLUMN "lateInterestMinor" INTEGER, ADD COLUMN "collectionCostMinor" INTEGER;
ALTER TABLE "ErpDueReminder" ADD CONSTRAINT "ErpDueReminder_review_shape"
    CHECK (("reviewedByUserId" IS NULL) = ("reviewHash" IS NULL)
       AND ("reviewHash" IS NULL OR "reviewHash" ~ '^[0-9a-f]{64}$')
       AND ("lateInterestMinor" IS NULL) = ("collectionCostMinor" IS NULL)
       AND ("lateInterestMinor" IS NULL OR ("reviewHash" IS NOT NULL AND "lateInterestMinor" >= 0
            AND "collectionCostMinor" >= 0 AND "reminderStage" <> 'DUE_SOON'))) NOT VALID;
ALTER TABLE "ErpDueReminder" VALIDATE CONSTRAINT "ErpDueReminder_review_shape";

-- ─── Which credential a mandate is for ────────────────────────────────────
ALTER TABLE "ErpNapAuthority" ADD COLUMN "credentialKind" TEXT;
ALTER TABLE "ErpNapAuthority" ADD CONSTRAINT "ErpNapAuthority_credential_kind"
    CHECK ("credentialKind" IS NULL OR "credentialKind" IN ('KEP', 'PIK')) NOT VALID;
ALTER TABLE "ErpNapAuthority" VALIDATE CONSTRAINT "ErpNapAuthority_credential_kind";

-- ─── What a payment to the revenue agency is for ─────────────────────────
ALTER TABLE "ErpPaymentObligation" ADD COLUMN "napPaymentCode" TEXT;
ALTER TABLE "ErpPaymentObligation" ADD CONSTRAINT "ErpPaymentObligation_nap_code"
    CHECK ("napPaymentCode" IS NULL OR ("obligationKind" = 'TAX' AND "napPaymentCode" IN ('110000', '551111', '561111', '581111'))) NOT VALID;
ALTER TABLE "ErpPaymentObligation" VALIDATE CONSTRAINT "ErpPaymentObligation_nap_code";

-- ─── None of the new columns changes after the row is written ────────────
-- The guards of these tables name their own columns; this one holds the new
-- ones, named by each trigger, for every writer.
CREATE OR REPLACE FUNCTION erp_columns_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    col text;
BEGIN
    FOREACH col IN ARRAY TG_ARGV LOOP
        IF (to_jsonb(NEW) -> col) IS DISTINCT FROM (to_jsonb(OLD) -> col) THEN
            RAISE EXCEPTION 'ERP_WRITTEN_ONCE: % of % never changes', col, TG_TABLE_NAME;
        END IF;
    END LOOP;
    RETURN NEW;
END
$$;
CREATE TRIGGER erp_sales_document_rate_once BEFORE UPDATE ON "ErpSalesDocument" FOR EACH ROW
    EXECUTE FUNCTION erp_columns_written_once('eurRate', 'eurRateDay', 'eurRateSource');
CREATE TRIGGER erp_tax_entry_number_once BEFORE UPDATE ON "ErpTaxEntry" FOR EACH ROW
    EXECUTE FUNCTION erp_columns_written_once('numberStanding', 'numberProofRef');
CREATE TRIGGER erp_due_reminder_review_once BEFORE UPDATE ON "ErpDueReminder" FOR EACH ROW
    EXECUTE FUNCTION erp_columns_written_once('reviewedByUserId', 'reviewHash', 'lateInterestMinor', 'collectionCostMinor');
CREATE TRIGGER erp_nap_authority_credential_once BEFORE UPDATE ON "ErpNapAuthority" FOR EACH ROW
    EXECUTE FUNCTION erp_columns_written_once('credentialKind');
CREATE TRIGGER erp_payment_obligation_code_once BEFORE UPDATE ON "ErpPaymentObligation" FOR EACH ROW
    EXECUTE FUNCTION erp_columns_written_once('napPaymentCode');

-- ─── The base rate of late interest ───────────────────────────────────────
CREATE TABLE "ErpLateInterestRate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fromDay" DATE NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "mainRate" TEXT NOT NULL,
    "rateSource" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpLateInterestRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ErpLateInterestRate_shape" CHECK (
        (EXTRACT(MONTH FROM "fromDay") IN (1, 7)) AND EXTRACT(DAY FROM "fromDay") = 1
        AND "revision" >= 1 AND "mainRate" ~ '^(0|[1-9][0-9]?)([.][0-9]{1,2})?$')
);
CREATE UNIQUE INDEX "ErpLateInterestRate_tenantId_fromDay_revision_key" ON "ErpLateInterestRate"("tenantId", "fromDay", "revision");
ALTER TABLE "ErpLateInterestRate" ADD CONSTRAINT "ErpLateInterestRate_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION erp_late_interest_rate_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_WRITTEN_ONCE: a recorded rate never changes';
    END IF;
    IF NEW."revision" <> 1 + COALESCE((SELECT MAX(r."revision") FROM "ErpLateInterestRate" r
         WHERE r."tenantId" = NEW."tenantId" AND r."fromDay" = NEW."fromDay"), 0) THEN
        RAISE EXCEPTION 'ERP_WRITTEN_ONCE: revisions of a rate follow on';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER erp_late_interest_rate_guard BEFORE INSERT OR UPDATE ON "ErpLateInterestRate"
    FOR EACH ROW EXECUTE FUNCTION erp_late_interest_rate_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpLateInterestRate" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpLateInterestRate" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpLateInterestRate']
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
RESET lock_timeout;

-- A sale routed to its issuer may be in another currency since 2026: the same
-- rules as before, with the currency line alone made wider. A document of
-- before the euro stays in lev or euro.
ALTER TABLE "ErpRoutedSource" DROP CONSTRAINT "ErpRoutedSource_shape";
ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_shape"
    CHECK ("sourceRevision" >= 1
       AND "sourceRef" ~ '^[A-Za-z0-9._:-]{1,64}$'
       AND "eventId" ~ '^[A-Za-z0-9._:-]{8,100}$'
       AND "sourceHash" ~ '^[0-9a-f]{64}$'
       AND "contractVersion" IN ('erp-source/1', 'crm-invoice-request/1')
       AND (("sourceKind" = 'CRM_INVOICE_REQUEST') = ("contractVersion" = 'crm-invoice-request/1'))
       AND ("currency" IN ('BGN', 'EUR') OR ("currency" ~ '^[A-Z]{3}$' AND "documentDay" >= DATE '2026-01-01'))
       AND "grossMinor" BETWEEN -2000000000 AND 2000000000
       AND ("status" <> 'HELD_FOR_REVIEW' OR "holdCode" IS NOT NULL)
       AND ("holdCode" IS NULL OR "holdCode" IN ('LATE_PRIOR_PERIOD', 'CROSSES_CUTOVER', 'EXTERNAL_RESULT_UNRESOLVED'))
       AND (("status" = 'REVIEWED') = ("reviewCode" IS NOT NULL AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL))
       AND ("reviewCode" IS NULL OR "reviewCode" IN ('CONFIRMED', 'VOIDED'))
       AND ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "boundByUserId")
       AND (("status" = 'EXTERNAL_CONFIRMED') = ("externalDocumentRef" IS NOT NULL) OR "status" = 'REVIEWED')
       AND ("status" <> 'EXTERNAL_CONFIRMED' OR "issuer" = 'EXTERNAL_HANDOFF')
       AND "version" >= 1) NOT VALID;
ALTER TABLE "ErpRoutedSource" VALIDATE CONSTRAINT "ErpRoutedSource_shape";
