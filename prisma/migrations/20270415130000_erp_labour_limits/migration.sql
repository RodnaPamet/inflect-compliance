-- The Labour Code's limits on overtime and leave (Inflect Business P32.3):
-- what was stated about one person's overtime, service and leave years, the
-- overtime a collective agreement allows the employer in a year, and pay codes
-- that say on which kind of day overtime was worked. Nothing already stored is
-- changed.

ALTER TYPE "ErpPayCode" ADD VALUE IF NOT EXISTS 'OVERTIME_REST_DAY';
ALTER TYPE "ErpPayCode" ADD VALUE IF NOT EXISTS 'OVERTIME_HOLIDAY';

CREATE TABLE "ErpLabourRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "recordKind" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "recordNo" INTEGER NOT NULL,
    "labourFacts" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpLabourRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpLabourRecord_employmentId_recordKind_subjectKey_recordNo_key"
    ON "ErpLabourRecord"("employmentId", "recordKind", "subjectKey", "recordNo");
CREATE INDEX "ErpLabourRecord_tenantId_employmentId_recordKind_idx" ON "ErpLabourRecord"("tenantId", "employmentId", "recordKind");
ALTER TABLE "ErpLabourRecord" ADD CONSTRAINT "ErpLabourRecord_tenantId_employmentId_fkey"
    FOREIGN KEY ("tenantId", "employmentId") REFERENCES "ErpEmployment"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpLabourRecord" ADD CONSTRAINT "ErpLabourRecord_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpLabourRecord" ADD CONSTRAINT "ErpLabourRecord_shape" CHECK (
    "recordNo" >= 1
    AND CASE "recordKind"
        WHEN 'OVERTIME_CASE' THEN length("subjectKey") BETWEEN 1 AND 64
        WHEN 'OVERTIME_ACKNOWLEDGED' THEN "subjectKey" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
        WHEN 'LEAVE_POSTPONED' THEN "subjectKey" ~ '^[0-9]{4}$'
        WHEN 'SERVICE_BEFORE' THEN "subjectKey" = '-'
        WHEN 'OPENING_YEARS' THEN "subjectKey" = '-'
        ELSE false
    END
);

CREATE OR REPLACE FUNCTION erp_labour_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_number integer;
BEGIN
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_HR_CROSS_TENANT: the employment is not in this workspace';
    END IF;
    IF NEW."recordKind" = 'OVERTIME_CASE' THEN
        PERFORM 1 FROM "ErpShift"
          WHERE "id" = NEW."subjectKey" AND "tenantId" = NEW."tenantId" AND "employmentId" = NEW."employmentId" AND "shiftKind" = 'WORKED';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_LABOUR_RECORD_STEP: an overtime case is about a worked shift of the same employment';
        END IF;
    END IF;
    SELECT COALESCE(max("recordNo"), 0) INTO last_number FROM "ErpLabourRecord"
      WHERE "employmentId" = NEW."employmentId" AND "recordKind" = NEW."recordKind" AND "subjectKey" = NEW."subjectKey";
    IF NEW."recordNo" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_LABOUR_RECORD_STEP: labour records of one subject are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_labour_record_guard BEFORE INSERT ON "ErpLabourRecord"
    FOR EACH ROW EXECUTE FUNCTION erp_labour_record_guard();
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpLabourRecord"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once('labourFacts');

-- ─── The overtime a collective agreement allows in a year ──────────────────

CREATE TABLE "ErpOvertimeAgreement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "agreementNumber" INTEGER NOT NULL,
    "fromYear" INTEGER NOT NULL,
    "yearHours" INTEGER NOT NULL,
    "sourceReference" TEXT NOT NULL,
    "agreementStatus" "ErpPayrollProfileStatus" NOT NULL DEFAULT 'DRAFT',
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpOvertimeAgreement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpOvertimeAgreement_bookId_agreementNumber_key" ON "ErpOvertimeAgreement"("bookId", "agreementNumber");
CREATE INDEX "ErpOvertimeAgreement_tenantId_bookId_agreementStatus_fromYear_idx" ON "ErpOvertimeAgreement"("tenantId", "bookId", "agreementStatus", "fromYear");
ALTER TABLE "ErpOvertimeAgreement" ADD CONSTRAINT "ErpOvertimeAgreement_tenantId_bookId_fkey"
    FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpOvertimeAgreement" ADD CONSTRAINT "ErpOvertimeAgreement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Labour Code art. 146(1) and (2): 150 hours a year, and no agreement allows more than 300.
ALTER TABLE "ErpOvertimeAgreement" ADD CONSTRAINT "ErpOvertimeAgreement_shape" CHECK (
    "agreementNumber" >= 1 AND "fromYear" BETWEEN 2020 AND 2100 AND "yearHours" BETWEEN 150 AND 300
    AND length(btrim("sourceReference")) > 0
    AND (("agreementStatus" = 'DRAFT') = ("decidedByUserId" IS NULL)) AND (("agreementStatus" = 'DRAFT') = ("decidedAt" IS NULL))
);
ALTER TABLE "ErpOvertimeAgreement" ADD CONSTRAINT "ErpOvertimeAgreement_two_people" CHECK ("decidedByUserId" IS DISTINCT FROM "preparedByUserId");

CREATE OR REPLACE FUNCTION erp_overtime_agreement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['agreementStatus', 'decidedByUserId', 'decidedAt', 'version'];
    last_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
        SELECT COALESCE(max("agreementNumber"), 0) INTO last_number FROM "ErpOvertimeAgreement" WHERE "bookId" = NEW."bookId";
        IF NEW."agreementNumber" <> last_number + 1 OR NEW."agreementStatus" <> 'DRAFT' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_LABOUR_RECORD_STEP: overtime agreements are drafted, and numbered in order';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."agreementStatus" <> 'DRAFT' OR NEW."agreementStatus" = 'DRAFT' OR NEW."version" <> OLD."version" + 1
       OR (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_LABOUR_RECORD_FIXED: an overtime agreement is only decided, once';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_overtime_agreement_guard BEFORE INSERT OR UPDATE ON "ErpOvertimeAgreement"
    FOR EACH ROW EXECUTE FUNCTION erp_overtime_agreement_guard();

-- ─── Grants and row-level security ─────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpLabourRecord", "ErpOvertimeAgreement" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpLabourRecord", "ErpOvertimeAgreement" FROM app_user;
        GRANT UPDATE ("agreementStatus", "decidedByUserId", "decidedAt", "version") ON "ErpOvertimeAgreement" TO app_user;
    END IF;
END
$$;

ALTER TABLE "ErpLabourRecord" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpLabourRecord" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpLabourRecord" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpLabourRecord" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpLabourRecord" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpLabourRecord" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "ErpOvertimeAgreement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpOvertimeAgreement" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpOvertimeAgreement" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpOvertimeAgreement" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpOvertimeAgreement" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpOvertimeAgreement" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
