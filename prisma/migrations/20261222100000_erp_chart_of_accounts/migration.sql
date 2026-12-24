-- Inflect Business P15.1a: an ERP book's chart of accounts and dimensions.
--
-- An account has a code, a nature (which side increases it), a kind (a
-- POSTING account takes lines, a PARENT account groups others), an optional
-- currency, a control kind (the subledger that alone may post to it), a
-- restricted flag (manual entries need a second person), the dimensions its
-- lines must name, a financial statement mapping and the days it is open
-- for. What an account is never changes once it exists; only its label,
-- mapping, restriction, required dimensions and closing day move.
--
-- Statutory accounting records (U21): the tenant purge retains both tables,
-- so their only foreign keys are to the Tenant tombstone, to the retained
-- book and to each other, and people are named by plain ids.
--
-- Additive only: two new tables and four enums. Nothing reads them unless a
-- workspace holds ERP, and no workspace in production does.

-- CreateEnum
CREATE TYPE "ErpAccountNature" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "ErpAccountKind" AS ENUM ('POSTING', 'PARENT');

-- CreateEnum
CREATE TYPE "ErpControlKind" AS ENUM ('NONE', 'RECEIVABLE', 'PAYABLE', 'VAT', 'PAYROLL', 'INVENTORY', 'BANK');

-- CreateEnum
CREATE TYPE "ErpDimension" AS ENUM ('COST_CENTER', 'PROJECT', 'DEPARTMENT');

-- CreateTable
CREATE TABLE "ErpAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "nature" "ErpAccountNature" NOT NULL,
    "kind" "ErpAccountKind" NOT NULL,
    "parentId" TEXT,
    "currency" TEXT,
    "controlKind" "ErpControlKind" NOT NULL DEFAULT 'NONE',
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "requiredDimensions" "ErpDimension"[],
    "statementLine" TEXT,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDimensionValue" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "dimension" "ErpDimension" NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpDimensionValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpAccount_tenantId_bookId_code_idx" ON "ErpAccount"("tenantId", "bookId", "code");

-- CreateIndex
CREATE INDEX "ErpAccount_parentId_idx" ON "ErpAccount"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpAccount_bookId_code_key" ON "ErpAccount"("bookId", "code");

-- CreateIndex
CREATE INDEX "ErpDimensionValue_tenantId_bookId_dimension_idx" ON "ErpDimensionValue"("tenantId", "bookId", "dimension");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDimensionValue_bookId_dimension_code_key" ON "ErpDimensionValue"("bookId", "dimension", "code");

-- AddForeignKey
ALTER TABLE "ErpAccount" ADD CONSTRAINT "ErpAccount_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpAccount" ADD CONSTRAINT "ErpAccount_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ErpAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpAccount" ADD CONSTRAINT "ErpAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDimensionValue" ADD CONSTRAINT "ErpDimensionValue_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDimensionValue" ADD CONSTRAINT "ErpDimensionValue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

-- A parent groups and takes no line: no control kind, no currency, no
-- required dimension. A mapping is a statement prefix and its path.
ALTER TABLE "ErpAccount" ADD CONSTRAINT "ErpAccount_shape"
    CHECK ("code" ~ '^[0-9]{2,8}(\.[0-9A-Z]{1,8}){0,2}$'
       AND char_length("label") BETWEEN 1 AND 200
       AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$')
       AND ("statementLine" IS NULL OR "statementLine" ~ '^(BS|PL|OB)(\.[A-Z0-9]{1,6}){1,6}$')
       AND ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
       AND ("parentId" IS NULL OR "parentId" <> "id")
       AND array_position("requiredDimensions", NULL) IS NULL
       AND ("kind" = 'POSTING' OR ("controlKind" = 'NONE' AND "currency" IS NULL
            AND cardinality("requiredDimensions") = 0 AND NOT "restricted"))
       AND "version" >= 1);

ALTER TABLE "ErpDimensionValue" ADD CONSTRAINT "ErpDimensionValue_shape"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'
       AND char_length("label") BETWEEN 1 AND 120
       AND "version" >= 1);

-- An account's parent is a PARENT account of the same book. What an account
-- is never changes: only its label, mapping, restriction, required
-- dimensions and closing day move, each change moving its version by one.
CREATE OR REPLACE FUNCTION erp_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
           OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
           OR NEW."code" IS DISTINCT FROM OLD."code"
           OR NEW."nature" IS DISTINCT FROM OLD."nature"
           OR NEW."kind" IS DISTINCT FROM OLD."kind"
           OR NEW."parentId" IS DISTINCT FROM OLD."parentId"
           OR NEW."currency" IS DISTINCT FROM OLD."currency"
           OR NEW."controlKind" IS DISTINCT FROM OLD."controlKind"
           OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
           OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
           OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" THEN
            RAISE EXCEPTION 'ERP_ACCOUNT_FIXED: an account''s code, nature, kind, parent, currency and control never change';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_ACCOUNT_FIXED: a change moves an account''s version by one';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."parentId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpAccount" p
         WHERE p."id" = NEW."parentId" AND p."tenantId" = NEW."tenantId"
           AND p."bookId" = NEW."bookId" AND p."kind" = 'PARENT') THEN
        RAISE EXCEPTION 'ERP_ACCOUNT_PARENT_INVALID: a parent is a PARENT account of the same book';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_account_guard ON "ErpAccount";
CREATE TRIGGER erp_account_guard BEFORE INSERT OR UPDATE ON "ErpAccount"
    FOR EACH ROW EXECUTE FUNCTION erp_account_guard();

-- A dimension value's book, dimension and code never change.
CREATE OR REPLACE FUNCTION erp_dimension_value_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'label' - 'active' - 'version' - 'updatedAt')
       IS DISTINCT FROM (to_jsonb(OLD) - 'label' - 'active' - 'version' - 'updatedAt') THEN
        RAISE EXCEPTION 'ERP_DIMENSION_VALUE_FIXED: a dimension value''s book, dimension and code never change';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DIMENSION_VALUE_FIXED: a change moves a value''s version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_dimension_value_guard ON "ErpDimensionValue";
CREATE TRIGGER erp_dimension_value_guard BEFORE UPDATE ON "ErpDimensionValue"
    FOR EACH ROW EXECUTE FUNCTION erp_dimension_value_guard();

-- Statutory records: the application never deletes them. A tenant purge
-- retains them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpAccount", "ErpDimensionValue" TO app_user;
        REVOKE DELETE ON "ErpAccount", "ErpDimensionValue" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpAccount', 'ErpDimensionValue']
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
