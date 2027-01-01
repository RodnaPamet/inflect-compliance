-- Checks against public sources and the records of duties with a date
-- (Inflect Business P30).
--
-- A VAT number's check is written before the question leaves and settled once,
-- a rate is the one the European Central Bank published first, and a duty's
-- record is never changed: a correction is the next one.

-- ─── Supplier bills: where the euro rate came from ─────────────────────────
-- Null on a bill approved before this, whose rate a person typed. The bill
-- guard freezes it with the rest of the approval. NOT VALID then VALIDATE, so
-- the check never holds the table while it reads the rows.
ALTER TABLE "ErpSupplierBill" ADD COLUMN "eurRateSource" TEXT;
ALTER TABLE "ErpSupplierBill" ADD CONSTRAINT "ErpSupplierBill_eur_rate_source"
    CHECK ("eurRateSource" IS NULL OR ("eurRate" IS NOT NULL AND "eurRateSource" IN ('ECB', 'TYPED'))) NOT VALID;
ALTER TABLE "ErpSupplierBill" VALIDATE CONSTRAINT "ErpSupplierBill_eur_rate_source";

-- ─── Tables ────────────────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "ErpVatNumberCheck" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "partyKind" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "viesCountryCode" TEXT NOT NULL,
    "checkedNumber" TEXT NOT NULL,
    "requesterCountryCode" TEXT,
    "requesterNumber" TEXT,
    "checkSource" TEXT NOT NULL,
    "outcome" TEXT,
    "serviceCode" TEXT,
    "consultationNumber" TEXT,
    "answeredOn" DATE,
    "viesAnswerText" TEXT,
    "answerHash" TEXT,
    "nameDiffers" BOOLEAN,
    "requestedByUserId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,

    CONSTRAINT "ErpVatNumberCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpReferenceRateRead" (
    "id" TEXT NOT NULL,
    "publisher" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "outcome" TEXT,
    "failureCode" TEXT,
    "earliestDay" DATE,
    "latestDay" DATE,
    "rateCount" INTEGER NOT NULL DEFAULT 0,
    "contentHash" TEXT,

    CONSTRAINT "ErpReferenceRateRead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpReferenceRate" (
    "id" TEXT NOT NULL,
    "publisher" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "rateDay" DATE NOT NULL,
    "unitsPerEuro" TEXT NOT NULL,
    "readId" TEXT NOT NULL,

    CONSTRAINT "ErpReferenceRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDutyRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "dutyCode" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "recordNo" INTEGER NOT NULL,
    "dutyState" TEXT NOT NULL,
    "authorityReference" TEXT,
    "doneOn" DATE,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "commandId" TEXT NOT NULL,

    CONSTRAINT "ErpDutyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpVatNumberCheck_tenantId_viesCountryCode_checkedNumber_re_idx" ON "ErpVatNumberCheck"("tenantId", "viesCountryCode", "checkedNumber", "requestedAt");

-- CreateIndex
CREATE INDEX "ErpVatNumberCheck_tenantId_partyKind_partyId_requestedAt_idx" ON "ErpVatNumberCheck"("tenantId", "partyKind", "partyId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpVatNumberCheck_tenantId_id_key" ON "ErpVatNumberCheck"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ErpVatNumberCheck_tenantId_commandId_key" ON "ErpVatNumberCheck"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpReferenceRateRead_publisher_requestedAt_idx" ON "ErpReferenceRateRead"("publisher", "requestedAt");

-- CreateIndex
CREATE INDEX "ErpReferenceRate_readId_idx" ON "ErpReferenceRate"("readId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpReferenceRate_publisher_currency_rateDay_key" ON "ErpReferenceRate"("publisher", "currency", "rateDay");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDutyRecord_tenantId_commandId_key" ON "ErpDutyRecord"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDutyRecord_tenantId_bookId_dutyCode_periodLabel_recordNo_key" ON "ErpDutyRecord"("tenantId", "bookId", "dutyCode", "periodLabel", "recordNo");

-- AddForeignKey
ALTER TABLE "ErpVatNumberCheck" ADD CONSTRAINT "ErpVatNumberCheck_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpReferenceRate" ADD CONSTRAINT "ErpReferenceRate_readId_fkey" FOREIGN KEY ("readId") REFERENCES "ErpReferenceRateRead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDutyRecord" ADD CONSTRAINT "ErpDutyRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDutyRecord" ADD CONSTRAINT "ErpDutyRecord_tenantId_bookId_fkey" FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- Every compared column is also asked IS NOT NULL: a CHECK admits NULL.
ALTER TABLE "ErpVatNumberCheck" ADD CONSTRAINT "ErpVatNumberCheck_shape"
    CHECK ("partyKind" IN ('CUSTOMER', 'SUPPLIER')
       AND "viesCountryCode" ~ '^[A-Z]{2}$'
       AND "checkedNumber" ~ '^[A-Z0-9+*]{2,20}$'
       AND ("requesterCountryCode" IS NULL) = ("requesterNumber" IS NULL)
       AND "checkSource" IN ('VIES', 'TYPED')
       AND char_length("commandId") BETWEEN 8 AND 200
       AND ("consultationNumber" IS NULL OR char_length("consultationNumber") BETWEEN 1 AND 60)
       AND ("serviceCode" IS NULL OR "serviceCode" ~ '^[A-Z0-9_]{1,60}$')
       AND ("answerHash" IS NULL OR "answerHash" ~ '^[0-9a-f]{64}$')
       AND (("outcome" IS NULL) = ("settledAt" IS NULL))
       AND ("outcome" IS NULL OR "outcome" IN ('VALID', 'INVALID', 'UNKNOWN'))
       AND ("outcome" IS NULL OR ("outcome" = 'UNKNOWN') = ("serviceCode" IS NOT NULL))
       AND ("outcome" IS NULL OR ("outcome" = 'UNKNOWN') = ("answeredOn" IS NULL))
       AND ("outcome" IS NOT NULL OR ("consultationNumber" IS NULL AND "answeredOn" IS NULL AND "serviceCode" IS NULL AND "viesAnswerText" IS NULL))
       AND ("checkSource" = 'VIES' OR ("outcome" IS NOT NULL AND "outcome" <> 'UNKNOWN' AND "consultationNumber" IS NOT NULL AND "viesAnswerText" IS NULL)));

ALTER TABLE "ErpReferenceRateRead" ADD CONSTRAINT "ErpReferenceRateRead_shape"
    CHECK ("publisher" = 'ECB'
       AND (("outcome" IS NULL) = ("settledAt" IS NULL))
       AND ("outcome" IS NULL OR "outcome" IN ('READ', 'FAILED'))
       AND (("outcome" IS NOT DISTINCT FROM 'FAILED') = ("failureCode" IS NOT NULL))
       AND ("outcome" IS DISTINCT FROM 'READ' OR ("earliestDay" IS NOT NULL AND "latestDay" IS NOT NULL AND "contentHash" IS NOT NULL AND "rateCount" >= 1)));

ALTER TABLE "ErpReferenceRate" ADD CONSTRAINT "ErpReferenceRate_shape"
    CHECK ("publisher" = 'ECB' AND "currency" ~ '^[A-Z]{3}$' AND "unitsPerEuro" ~ '^(0|[1-9][0-9]{0,8})([.][0-9]{1,6})?$' AND "unitsPerEuro" ~ '[1-9]');

ALTER TABLE "ErpDutyRecord" ADD CONSTRAINT "ErpDutyRecord_shape"
    CHECK ("dutyCode" ~ '^[A-Z0-9_]{3,60}$'
       AND "periodLabel" ~ '^[0-9]{4}(-(0[1-9]|1[0-2])(-[0-3][0-9])?|-Q[1-4])?$'
       AND "recordNo" >= 1
       AND "dutyState" IN ('OPEN', 'DONE', 'NOT_OWED', 'WITHDRAWN')
       AND (("dutyState" = 'DONE') = ("doneOn" IS NOT NULL))
       AND (("dutyState" = 'DONE') = ("authorityReference" IS NOT NULL))
       AND ("authorityReference" IS NULL OR char_length("authorityReference") BETWEEN 1 AND 120)
       AND char_length("commandId") BETWEEN 8 AND 200);

-- ─── What never changes ────────────────────────────────────────────────────
-- A check is asked about the same number for good and settled once. The one
-- other write let through is a key rotation sealing the answer again.
CREATE OR REPLACE FUNCTION erp_vat_number_check_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    settling text[] := ARRAY['outcome', 'serviceCode', 'consultationNumber', 'answeredOn', 'viesAnswerText', 'answerHash', 'nameDiffers', 'settledAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (SELECT 1 FROM "ErpBook" b WHERE b."id" = NEW."bookId" AND b."tenantId" = NEW."tenantId") THEN
            RAISE EXCEPTION 'ERP_VAT_CHECK_FIXED: the book is not this workspace''s';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'viesAnswerText') = (to_jsonb(OLD) - 'viesAnswerText')
       AND OLD."viesAnswerText" ~ '^v[12]:' AND (NEW."viesAnswerText" ~ '^v2:' OR (OLD."viesAnswerText" ~ '^v1:' AND NEW."viesAnswerText" ~ '^v1:')) THEN
        RETURN NEW;
    END IF;
    IF OLD."settledAt" IS NOT NULL OR NEW."settledAt" IS NULL OR (to_jsonb(NEW) - settling) IS DISTINCT FROM (to_jsonb(OLD) - settling) THEN
        RAISE EXCEPTION 'ERP_VAT_CHECK_FIXED: a check is settled once';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_vat_number_check_guard BEFORE INSERT OR UPDATE ON "ErpVatNumberCheck"
    FOR EACH ROW EXECUTE FUNCTION erp_vat_number_check_guard();

CREATE OR REPLACE FUNCTION erp_duty_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_DUTY_RECORD_FIXED: a record of a duty never changes';
    END IF;
    IF NEW."recordNo" <> 1 + COALESCE((SELECT max(r."recordNo") FROM "ErpDutyRecord" r
                                        WHERE r."tenantId" = NEW."tenantId" AND r."bookId" = NEW."bookId" AND r."dutyCode" = NEW."dutyCode" AND r."periodLabel" = NEW."periodLabel"), 0) THEN
        RAISE EXCEPTION 'ERP_DUTY_RECORD_FIXED: records of a duty are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_duty_record_guard BEFORE INSERT OR UPDATE ON "ErpDutyRecord"
    FOR EACH ROW EXECUTE FUNCTION erp_duty_record_guard();

CREATE OR REPLACE FUNCTION erp_reference_rate_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_REFERENCE_RATE_FIXED: a published rate never changes';
END;
$$;
CREATE TRIGGER erp_reference_rate_guard BEFORE UPDATE OR DELETE ON "ErpReferenceRate"
    FOR EACH ROW EXECUTE FUNCTION erp_reference_rate_guard();

CREATE OR REPLACE FUNCTION erp_reference_rate_read_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."settledAt" IS NOT NULL OR NEW."settledAt" IS NULL OR NEW."id" <> OLD."id" OR NEW."publisher" <> OLD."publisher" OR NEW."requestedAt" <> OLD."requestedAt" THEN
        RAISE EXCEPTION 'ERP_REFERENCE_RATE_FIXED: a reading is settled once';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_reference_rate_read_guard BEFORE UPDATE ON "ErpReferenceRateRead"
    FOR EACH ROW EXECUTE FUNCTION erp_reference_rate_read_guard();

-- The application deletes none of these. A tenant purge retains the first two.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpVatNumberCheck" TO app_user;
        GRANT SELECT, INSERT ON "ErpDutyRecord", "ErpReferenceRate" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "ErpReferenceRateRead" TO app_user;
        REVOKE DELETE ON "ErpVatNumberCheck", "ErpDutyRecord", "ErpReferenceRate", "ErpReferenceRateRead" FROM app_user;
        REVOKE UPDATE ON "ErpDutyRecord", "ErpReferenceRate" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpVatNumberCheck', 'ErpDutyRecord']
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
