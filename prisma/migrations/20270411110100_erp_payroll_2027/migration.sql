-- Payroll for 2027 (Inflect Business P29): what an employee states for their
-- monthly tax reliefs, and the account the tax on food vouchers is owed on.
-- Nothing already stored is changed.

CREATE TABLE "ErpReliefStatement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "statementNumber" INTEGER NOT NULL,
    "reliefFacts" TEXT NOT NULL,
    "sourceReference" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpReliefStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpReliefStatement_employmentId_statementNumber_key" ON "ErpReliefStatement"("employmentId", "statementNumber");
CREATE INDEX "ErpReliefStatement_tenantId_employmentId_idx" ON "ErpReliefStatement"("tenantId", "employmentId");
ALTER TABLE "ErpReliefStatement" ADD CONSTRAINT "ErpReliefStatement_tenantId_employmentId_fkey"
    FOREIGN KEY ("tenantId", "employmentId") REFERENCES "ErpEmployment"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpReliefStatement" ADD CONSTRAINT "ErpReliefStatement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpReliefStatement" ADD CONSTRAINT "ErpReliefStatement_shape" CHECK (
    "statementNumber" >= 1 AND "effectiveFrom" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND length(btrim("sourceReference")) > 0
);

CREATE OR REPLACE FUNCTION erp_relief_statement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_number integer;
BEGIN
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the employment is not in this workspace';
    END IF;
    SELECT COALESCE(max("statementNumber"), 0) INTO last_number FROM "ErpReliefStatement" WHERE "employmentId" = NEW."employmentId";
    IF NEW."statementNumber" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_RELIEF_STEP: relief statements are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_relief_statement_guard BEFORE INSERT ON "ErpReliefStatement"
    FOR EACH ROW EXECUTE FUNCTION erp_relief_statement_guard();
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpReliefStatement"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once('reliefFacts');

-- ─── The account of the tax on food vouchers ───────────────────────────────

ALTER TABLE "ErpPayrollPostingMap" ADD COLUMN "voucherTaxAccountId" TEXT;

-- As before, and the new account too where the map has one.
CREATE OR REPLACE FUNCTION erp_payroll_posting_map_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_number integer;
    account text;
BEGIN
    PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
    SELECT COALESCE(max("mapNumber"), 0) INTO last_number FROM "ErpPayrollPostingMap" WHERE "bookId" = NEW."bookId";
    IF NEW."mapNumber" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_MAP_STEP: posting maps are numbered in order';
    END IF;
    FOREACH account IN ARRAY array_remove(ARRAY[
        NEW."wagesExpenseAccountId", NEW."contributionsExpenseAccountId", NEW."netPayAccountId", NEW."incomeTaxAccountId",
        NEW."stateInsuranceAccountId", NEW."supplementaryPensionAccountId", NEW."professionalPensionAccountId",
        NEW."healthInsuranceAccountId", NEW."netDeductionsAccountId", NEW."voucherTaxAccountId"
    ], NULL) LOOP
        PERFORM 1 FROM "ErpAccount"
          WHERE "id" = account AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId"
            AND "kind" = 'POSTING' AND "controlKind" IN ('NONE', 'PAYROLL');
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_MAP_ACCOUNT: payroll posts only to posting accounts of its own book';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;

-- No declaration read says it carries this tax, so none may state it.
ALTER TABLE "ErpDeclarationLiability" DROP CONSTRAINT "ErpDeclarationLiability_shape";
ALTER TABLE "ErpDeclarationLiability"
    ADD CONSTRAINT "ErpDeclarationLiability_shape" CHECK ("amountMinor" >= 0 AND "liability" NOT IN ('NET_PAY', 'NET_DEDUCTIONS', 'VOUCHER_TAX'));

-- ─── Grants and row-level security ─────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpReliefStatement" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpReliefStatement" FROM app_user;
    END IF;
END
$$;

ALTER TABLE "ErpReliefStatement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpReliefStatement" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpReliefStatement" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpReliefStatement" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpReliefStatement" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpReliefStatement" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
