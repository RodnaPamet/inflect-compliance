-- #6041 (auditor step 12) — EXTERNAL_AUDITOR joins BUILT_IN_SCOPE_ROLES.
--
-- An External auditor's reach is its own grant on the request context, never a
-- permission set. A custom role REPLACES a membership's permissions at
-- resolution (`customRole.baseRole ?? role`), so on an EXTERNAL_AUDITOR
-- membership it would hand an outside party the custom role's base — every
-- `<domain>.view` key at least. The usecases refuse the combination
-- (`mayCarryCustomRole`, src/lib/roles.ts); these CHECKs are the backstop, as
-- they are for OWNER and AI_ADMIN (#3720, #3734):
--
--   TenantMembership_built_in_scope_role_no_custom_role — the membership
--     carries no custom role;
--   TenantCustomRole_base_role_not_built_in_scope — no custom role is built on
--     the role, because a carrier resolves to the role's base.
--
-- Each is dropped and re-added under the SAME name, widened, exactly as
-- 20261018180000 and 20261019005000 say a role added to the list must be.
-- NOT VALID then a conditional VALIDATE, for the same reason as there: a plain
-- ADD scans and fails `migrate deploy` on an offending row, and the entrypoint
-- re-runs that on every container start (P3009, the #2745 outage shape). Every
-- offending row the old CHECK tolerated (if one was ever left NOT VALID) is an
-- OWNER or AI_ADMIN row, so re-adding NOT VALID leaves that state as it was;
-- no EXTERNAL_AUDITOR row can exist, because nothing writes the value yet.
--
-- The literal 'EXTERNAL_AUDITOR' is safe here: 20261202120000_role_external_auditor
-- added and committed it in its own migration and transaction.
--
-- FORWARD-ONLY. Prisma does not model CHECK constraints, so this produces no
-- `migrate diff` residue.

ALTER TABLE "TenantMembership"
    DROP CONSTRAINT IF EXISTS "TenantMembership_built_in_scope_role_no_custom_role";

ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_built_in_scope_role_no_custom_role"
    CHECK (NOT ("role" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR') AND "customRoleId" IS NOT NULL))
    NOT VALID;

ALTER TABLE "TenantCustomRole"
    DROP CONSTRAINT IF EXISTS "TenantCustomRole_base_role_not_built_in_scope";

ALTER TABLE "TenantCustomRole"
    ADD CONSTRAINT "TenantCustomRole_base_role_not_built_in_scope"
    CHECK ("baseRole" NOT IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR'))
    NOT VALID;

DO $$
DECLARE
    offending INTEGER;
BEGIN
    SELECT COUNT(*) INTO offending
    FROM "TenantMembership"
    WHERE "role" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR')
      AND "customRoleId" IS NOT NULL;

    IF offending = 0 THEN
        ALTER TABLE "TenantMembership"
            VALIDATE CONSTRAINT "TenantMembership_built_in_scope_role_no_custom_role";
    ELSE
        RAISE WARNING
            '#6041: % TenantMembership row(s) hold a built-in-scope role with a custom role. '
            'CHECK "TenantMembership_built_in_scope_role_no_custom_role" is left NOT VALID '
            '(see 20261018180000 for the review and VALIDATE steps).',
            offending;
    END IF;
END $$;

DO $$
DECLARE
    offending INTEGER;
BEGIN
    SELECT COUNT(*) INTO offending
    FROM "TenantCustomRole"
    WHERE "baseRole" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR');

    IF offending = 0 THEN
        ALTER TABLE "TenantCustomRole"
            VALIDATE CONSTRAINT "TenantCustomRole_base_role_not_built_in_scope";
    ELSE
        RAISE WARNING
            '#6041: % TenantCustomRole row(s) are built on a built-in-scope role. '
            'CHECK "TenantCustomRole_base_role_not_built_in_scope" is left NOT VALID '
            '(see 20261019005000 for the review and VALIDATE steps).',
            offending;
    END IF;
END $$;
