-- What the database holds of a guest of the Islestone module (part 8.4f): the
-- rules that name the confined roles learn PROJECT_GUEST, and a person of a
-- project gets a level when they are a guest of it. Read by this release; nothing
-- writes the role before every container has it (20270305110000).
--
-- Prisma sends this file statement by statement, each in a transaction of its own,
-- so what must hold together stands between BEGIN and COMMIT.
--
-- FORWARD-ONLY. An older build does not select the column and never meets the
-- role, so rolling the application back needs nothing here. Prisma models no CHECK
-- and no trigger, so this leaves no `migrate diff` residue.

-- 1. No custom role on a guest, and none built on the role, as for every role
--    whose reach is no permission set (20261211160100 says why). Re-added under
--    the same names, NOT VALID, then validated where the rows allow it.
BEGIN;
ALTER TABLE "TenantMembership"
    DROP CONSTRAINT IF EXISTS "TenantMembership_built_in_scope_role_no_custom_role";
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_built_in_scope_role_no_custom_role"
    CHECK (NOT ("role" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST') AND "customRoleId" IS NOT NULL))
    NOT VALID;
COMMIT;

BEGIN;
ALTER TABLE "TenantCustomRole"
    DROP CONSTRAINT IF EXISTS "TenantCustomRole_base_role_not_built_in_scope";
ALTER TABLE "TenantCustomRole"
    ADD CONSTRAINT "TenantCustomRole_base_role_not_built_in_scope"
    CHECK ("baseRole" NOT IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'))
    NOT VALID;
COMMIT;

-- 2. No restricted key (payroll, bank, treasury) on a guest.
BEGIN;
ALTER TABLE "TenantMembership"
    DROP CONSTRAINT IF EXISTS "TenantMembership_restricted_access_not_confined";
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_restricted_access_not_confined"
    CHECK (cardinality("restrictedAccess") = 0 OR "role" NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'))
    NOT VALID;
COMMIT;

DO $$
DECLARE
    offending INTEGER;
BEGIN
    SELECT COUNT(*) INTO offending FROM "TenantMembership"
     WHERE "role" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST') AND "customRoleId" IS NOT NULL;
    IF offending = 0 THEN
        ALTER TABLE "TenantMembership" VALIDATE CONSTRAINT "TenantMembership_built_in_scope_role_no_custom_role";
    ELSE
        RAISE WARNING
            '% TenantMembership row(s) hold a built-in-scope role with a custom role. '
            'CHECK "TenantMembership_built_in_scope_role_no_custom_role" is left NOT VALID '
            '(see 20261018180000 for the review and VALIDATE steps).', offending;
    END IF;
END $$;

DO $$
DECLARE
    offending INTEGER;
BEGIN
    SELECT COUNT(*) INTO offending FROM "TenantCustomRole"
     WHERE "baseRole" IN ('OWNER', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST');
    IF offending = 0 THEN
        ALTER TABLE "TenantCustomRole" VALIDATE CONSTRAINT "TenantCustomRole_base_role_not_built_in_scope";
    ELSE
        RAISE WARNING
            '% TenantCustomRole row(s) are built on a built-in-scope role. '
            'CHECK "TenantCustomRole_base_role_not_built_in_scope" is left NOT VALID '
            '(see 20261019005000 for the review and VALIDATE steps).', offending;
    END IF;
END $$;

-- The one before it was valid and named fewer roles; no row carries the new one.
ALTER TABLE "TenantMembership" VALIDATE CONSTRAINT "TenantMembership_restricted_access_not_confined";

-- 3. A module role row. A confined membership holds none, but a guest may hold
--    the one that says what they are: PM's GUEST. And GUEST is theirs alone, so
--    that a guest of the module is always somebody the edge, the server and the
--    frame hold to the list of what a guest may open. The trigger now asks when the
--    role changes too.
BEGIN;
CREATE OR REPLACE FUNCTION tenant_module_role_not_confined()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_role "Role";
BEGIN
    SELECT m."role" INTO v_role
      FROM "TenantMembership" m
     WHERE m."tenantId" = NEW."tenantId" AND m."userId" = NEW."userId";
    IF v_role IN ('EXTERNAL_AUDITOR', 'CLIENT')
       OR (v_role = 'PROJECT_GUEST' AND NEW."role" <> 'GUEST') THEN
        RAISE EXCEPTION 'TENANT_MODULE_ROLE_CONFINED: a confined membership holds no module role'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."role" = 'GUEST' AND v_role IS DISTINCT FROM 'PROJECT_GUEST' THEN
        RAISE EXCEPTION 'TENANT_MODULE_ROLE_GUEST: only a PROJECT_GUEST membership is a guest of the module'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tenant_module_role_not_confined ON "TenantModuleRole";
CREATE TRIGGER tenant_module_role_not_confined
    BEFORE INSERT OR UPDATE OF "tenantId", "userId", "role" ON "TenantModuleRole"
    FOR EACH ROW EXECUTE FUNCTION tenant_module_role_not_confined();
COMMIT;

-- 4. The level of a guest in one project. Nullable, without a default: a catalogue
--    change alone, and no row that stands is a guest's.
ALTER TABLE "pm"."ProjectMember" ADD COLUMN "guestLevel" TEXT;
ALTER TABLE "pm"."ProjectMember"
    ADD CONSTRAINT "ProjectMember_guest_level_known"
    CHECK ("guestLevel" IS NULL OR "guestLevel" IN ('READ', 'COMMENT', 'CONTRIBUTE'));

--    A guest's row carries a level and nobody else's does. A CHECK cannot read the
--    membership, so this trigger asks when the row is written and the next one when
--    the role changes. The reader fails closed without either.
CREATE OR REPLACE FUNCTION "pm".project_member_level_is_a_guests()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_guest BOOLEAN;
BEGIN
    SELECT m."role" = 'PROJECT_GUEST' INTO v_guest
      FROM "public"."TenantMembership" m
     WHERE m."tenantId" = NEW."tenantId" AND m."userId" = NEW."userId";
    IF COALESCE(v_guest, false) IS DISTINCT FROM (NEW."guestLevel" IS NOT NULL) THEN
        RAISE EXCEPTION 'PROJECT_MEMBER_GUEST_LEVEL: a guest is in a project with a level, and nobody else has one'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER project_member_level_is_a_guests
    BEFORE INSERT OR UPDATE ON "pm"."ProjectMember"
    FOR EACH ROW EXECUTE FUNCTION "pm".project_member_level_is_a_guests();

-- 5. A membership that moves into a confined role or out of the guest's. What it
--    held under the other role goes first: a module role, and, across the guest's
--    border, the projects it is in.
CREATE OR REPLACE FUNCTION tenant_membership_confined_has_no_module_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."role" IS NOT DISTINCT FROM NEW."role" THEN
        RETURN NEW;
    END IF;
    IF (NEW."role" IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST') OR OLD."role" = 'PROJECT_GUEST')
       AND EXISTS (
           SELECT 1 FROM "TenantModuleRole" r
           WHERE r."tenantId" = NEW."tenantId" AND r."userId" = NEW."userId"
       ) THEN
        RAISE EXCEPTION 'TENANT_MODULE_ROLE_CONFINED: a membership with a module role cannot move into a confined role'
            USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."role" = 'PROJECT_GUEST' OR OLD."role" = 'PROJECT_GUEST')
       AND EXISTS (
           SELECT 1 FROM "pm"."ProjectMember" p
           WHERE p."tenantId" = NEW."tenantId" AND p."userId" = NEW."userId"
       ) THEN
        RAISE EXCEPTION 'PROJECT_MEMBER_GUEST_LEVEL: a membership in a project cannot become a guest''s or stop being one'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- 6. A guest keeps no module seat, as the other confined roles keep none: the
--    sweep of 20261220110000, with this one role more. Question 39 of the owner's
--    list (do guests cost a seat?) on its recommended answer, no; its other half in
--    code is `seatHolderMembership` (src/lib/server/module-grants.server.ts).
CREATE OR REPLACE FUNCTION organization_module_seat_count(p_org TEXT, p_module TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_module "GrantedModule";
    v_tenant TEXT;
    v_live   INTEGER;
BEGIN
    IF p_org IS NULL OR p_module IS NULL THEN
        RAISE EXCEPTION 'MODULE_SEAT_COUNT_ARGUMENTS: an organization and a module are required';
    END IF;
    v_module := p_module::"GrantedModule";
    IF current_setting('role', true) = 'app_user' THEN
        v_tenant := nullif(current_setting('app.tenant_id', true), '');
        IF v_tenant IS NULL OR NOT EXISTS (
            SELECT 1 FROM "Tenant" WHERE "id" = v_tenant AND "organizationId" = p_org AND "deletedAt" IS NULL
        ) THEN
            RAISE EXCEPTION 'MODULE_SEAT_NOT_THIS_ORGANIZATION: the workspace in context is not in this organization';
        END IF;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('org-module-seat:' || p_org || ':' || p_module));

    UPDATE "OrganizationModuleSeat" s
       SET "state" = 'RELEASED', "releasedAt" = now(), "releaseCode" = 'HOLDER_LEFT'
     WHERE s."organizationId" = p_org AND s."module" = v_module AND s."state" = 'CLAIMED'
       AND NOT EXISTS (
           SELECT 1 FROM "TenantMembership" m JOIN "Tenant" t ON t."id" = m."tenantId"
            WHERE m."userId" = s."userId" AND m."status" = 'ACTIVE'
              AND m."role" NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST')
              AND t."organizationId" = p_org AND t."deletedAt" IS NULL);

    UPDATE "OrganizationModuleSeat" s
       SET "state" = 'RELEASED', "releasedAt" = now(), "releaseCode" = 'INVITE_CLOSED'
     WHERE s."organizationId" = p_org AND s."module" = v_module AND s."state" = 'RESERVED'
       AND (s."reservedUntil" <= now() OR NOT EXISTS (
           SELECT 1 FROM "TenantInvite" i JOIN "Tenant" t ON t."id" = i."tenantId"
            WHERE i."id" = s."inviteId" AND i."revokedAt" IS NULL AND i."expiresAt" > now()
              AND (i."acceptedAt" IS NULL OR i."acceptedAt" > now() - interval '1 hour')
              AND t."organizationId" = p_org AND t."deletedAt" IS NULL));

    SELECT count(*) INTO v_live
      FROM "OrganizationModuleSeat"
     WHERE "organizationId" = p_org AND "module" = v_module AND "state" IN ('RESERVED', 'CLAIMED');
    RETURN v_live;
END;
$$;
