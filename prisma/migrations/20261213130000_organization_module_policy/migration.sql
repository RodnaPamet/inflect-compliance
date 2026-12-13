-- Inflect Business P02.1b (decision D2 of docs/inflect-business/module-contracts.md).
--
-- An organization's module policy mode. LEGACY (the default, so every
-- existing organization keeps exactly what it reaches today) lets the product
-- edition decide GRC and Audit. EXPLICIT reaches the Platform surfaces and the
-- modules the organization holds, nothing else. Additive: one enum, one
-- column with a default, one trigger, one audit action.

CREATE TYPE "ModulePolicyMode" AS ENUM ('LEGACY', 'EXPLICIT');

ALTER TABLE "Organization" ADD COLUMN "modulePolicy" "ModulePolicyMode" NOT NULL DEFAULT 'LEGACY';

-- One-way: an explicit organization never falls back to legacy, whoever
-- writes. A fall-back would hand every workspace of a CRM-only or ERP-only
-- organization the whole Compliance product.
CREATE OR REPLACE FUNCTION organization_module_policy_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."modulePolicy" = 'EXPLICIT' AND NEW."modulePolicy" IS DISTINCT FROM 'EXPLICIT' THEN
        RAISE EXCEPTION 'MODULE_POLICY_ONE_WAY: an explicit organization never returns to legacy';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER organization_module_policy_one_way
    BEFORE UPDATE OF "modulePolicy" ON "Organization"
    FOR EACH ROW EXECUTE FUNCTION organization_module_policy_one_way();

ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_POLICY_EXPLICIT';
