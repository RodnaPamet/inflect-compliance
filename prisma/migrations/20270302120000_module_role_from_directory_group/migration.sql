-- Roles in the PM module from directory groups (Islestone, part 8.3b;
-- `docs/inflect-business/islestone-module.md`, "As built (8.3b …)").
--
-- Two nullable columns, both empty until an administrator names a role in the
-- module on a group mapping. One release: a container that does not know them
-- reads and writes these tables as before. It gives no role from a group, and
-- a role it writes by hand is a person's, because it raises "version" and
-- leaves "groupVersion" behind.
--
-- Rollback: drop the two columns. A role a group gave stays, as one given by
-- hand.

-- The role a directory group gives in the module. Never OWNER, which a person
-- gives, and never GUEST, which waits for guests (8.4).
ALTER TABLE "TenantEntraGroupMapping" ADD COLUMN "pmRole" TEXT;
ALTER TABLE "TenantEntraGroupMapping" ADD CONSTRAINT "TenantEntraGroupMapping_pmRole_known"
    CHECK ("pmRole" IS NULL OR "pmRole" IN ('ADMIN', 'MEMBER', 'VIEWER'));

-- Who gave the role: a group, while "groupVersion" equals "version".
ALTER TABLE "TenantModuleRole" ADD COLUMN "groupVersion" INTEGER;
ALTER TABLE "TenantModuleRole" ADD CONSTRAINT "TenantModuleRole_group_gives_no_owner_or_guest"
    CHECK ("groupVersion" IS DISTINCT FROM "version" OR "role" NOT IN ('OWNER', 'GUEST'));
