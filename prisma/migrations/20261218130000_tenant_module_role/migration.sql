-- The module role layer, deploy 1 (owner decision 802; Inflect Business
-- `docs/inflect-business/islestone-module.md`, section 5, pull request P4).
--
-- A member's role WITHIN a role-layered module, beside their inflect role.
-- Today only PM declares a layer. Nothing writes the table in this deploy:
-- every reader resolves a member with no row to the default from the inflect
-- role (decision 817), so the table starts empty and changes nothing until
-- P5 ships its one writer.
--
-- Rollback: drop the table and its two trigger functions. No other table
-- refers to it, and no reader requires a row.

CREATE TABLE "TenantModuleRole" (
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "role" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TenantModuleRole_pkey" PRIMARY KEY ("tenantId", "userId", "module")
);

ALTER TABLE "TenantModuleRole" ADD CONSTRAINT "TenantModuleRole_tenantId_userId_fkey"
    FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Each module names its own roles. A module that gains a layer widens this
-- CHECK in its own migration; a module not listed takes no row at all.
ALTER TABLE "TenantModuleRole" ADD CONSTRAINT "TenantModuleRole_role_known"
    CHECK (
        ("module" = 'PM' AND "role" IN ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST'))
    );

ALTER TABLE "TenantModuleRole" ADD CONSTRAINT "TenantModuleRole_version_positive"
    CHECK ("version" >= 1);

-- A confined membership (EXTERNAL_AUDITOR, CLIENT) holds no module role. A
-- CHECK cannot read the membership, so two triggers hold it: one refuses the
-- row, the other refuses moving a membership that has one into a confined
-- role (the reader also resolves a confined role to none, whatever a row says).
CREATE OR REPLACE FUNCTION tenant_module_role_not_confined()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "TenantMembership" m
        WHERE m."tenantId" = NEW."tenantId"
          AND m."userId" = NEW."userId"
          AND m."role" IN ('EXTERNAL_AUDITOR', 'CLIENT')
    ) THEN
        RAISE EXCEPTION 'TENANT_MODULE_ROLE_CONFINED: a confined membership holds no module role'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_module_role_not_confined
    BEFORE INSERT OR UPDATE OF "tenantId", "userId" ON "TenantModuleRole"
    FOR EACH ROW EXECUTE FUNCTION tenant_module_role_not_confined();

CREATE OR REPLACE FUNCTION tenant_membership_confined_has_no_module_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."role" IN ('EXTERNAL_AUDITOR', 'CLIENT')
       AND OLD."role" IS DISTINCT FROM NEW."role"
       AND EXISTS (
           SELECT 1 FROM "TenantModuleRole" r
           WHERE r."tenantId" = NEW."tenantId" AND r."userId" = NEW."userId"
       ) THEN
        RAISE EXCEPTION 'TENANT_MODULE_ROLE_CONFINED: a membership with a module role cannot move into a confined role'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_membership_confined_has_no_module_role
    BEFORE UPDATE OF "role" ON "TenantMembership"
    FOR EACH ROW EXECUTE FUNCTION tenant_membership_confined_has_no_module_role();

GRANT SELECT, INSERT, UPDATE, DELETE ON "TenantModuleRole" TO app_user;

ALTER TABLE "TenantModuleRole" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantModuleRole" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "TenantModuleRole";
CREATE POLICY tenant_isolation ON "TenantModuleRole"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS tenant_isolation_insert ON "TenantModuleRole";
CREATE POLICY tenant_isolation_insert ON "TenantModuleRole"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS superuser_bypass ON "TenantModuleRole";
CREATE POLICY superuser_bypass ON "TenantModuleRole"
    USING (current_setting('role') != 'app_user');
