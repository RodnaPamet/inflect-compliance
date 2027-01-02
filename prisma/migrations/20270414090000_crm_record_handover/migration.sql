-- CRM: a sales manager hands over the private records of an owner who left.
--
-- A private account's tasks are readable only by its owner
-- (`Task.visibleToUserId`, the RESTRICTIVE policy `task_visible_to`), so once
-- that owner has left, nobody can see them, the sales manager included, and the
-- handover cannot point them at the new owner through the ordinary writers,
-- which read and write under row-level security. Two functions do the two
-- steps the policy refuses the manager, and nothing else, in the handover's
-- own transaction:
--
--   1. `crm_release_departed_owner_tasks` clears `visibleToUserId` on the CRM
--      tasks about the named accounts while those accounts are still PRIVATE
--      and still the departed owner's. The handover then moves the accounts
--      and gives the open tasks to the new owner through the ordinary writers.
--   2. `crm_keep_handed_over_tasks_private` gives those tasks back their one
--      reader, the new owner, once the accounts are theirs: it sets
--      `visibleToUserId` only on CRM tasks with no reader about accounts that
--      are PRIVATE and owned by that person, which is what such a task must
--      read as anyway (a private account's tasks are its owner's alone).
--
-- Both follow the search functions' shape (20270116100100):
--   - owned by a role that cannot log in, is not a superuser, inherits
--     nothing, is a member of nothing, is BYPASSRLS, and holds exactly the
--     column privileges the body uses;
--   - reading the workspace from `app.tenant_id` and whether CRM is held from
--     `app.held_modules`, never from an argument alone; it answers 0 without a
--     person (`app.user_id`) or when that person is the one who left;
--   - the first refusing an owner who is still an ACTIVE member in a product
--     role (only a departed owner's tasks are released), the second a new
--     owner who is not one;
--   - with a fixed `search_path`, executable by `app_user` alone.
--
-- Additive: the previous image reads none of it.

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_crm_handover_definer') THEN
        CREATE ROLE app_crm_handover_definer NOLOGIN;
    END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL;
END
$$;
ALTER ROLE app_crm_handover_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS CONNECTION LIMIT 0;

GRANT USAGE ON SCHEMA public TO app_crm_handover_definer;
GRANT SELECT ("id", "tenantId", "sourceModule", "visibleToUserId") ON "Task" TO app_crm_handover_definer;
GRANT UPDATE ("visibleToUserId") ON "Task" TO app_crm_handover_definer;
GRANT SELECT ("tenantId", "taskId", "entityType", "entityId") ON "TaskLink" TO app_crm_handover_definer;
GRANT SELECT ("id", "tenantId", "ownerUserId", "visibility") ON "CrmAccount" TO app_crm_handover_definer;
GRANT SELECT ("tenantId", "userId", "status", "role") ON "TenantMembership" TO app_crm_handover_definer;

CREATE FUNCTION crm_release_departed_owner_tasks(p_from_user_id TEXT, p_account_ids TEXT[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_tenant  TEXT := NULLIF(current_setting('app.tenant_id', true), '');
    v_person  TEXT := NULLIF(current_setting('app.user_id', true), '');
    v_released INTEGER;
BEGIN
    IF v_tenant IS NULL OR v_person IS NULL OR p_from_user_id IS NULL OR v_person = p_from_user_id THEN
        RETURN 0;
    END IF;
    IF NOT ('CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ','))) THEN
        RETURN 0;
    END IF;
    IF p_account_ids IS NULL OR cardinality(p_account_ids) = 0 OR cardinality(p_account_ids) > 500 THEN
        RETURN 0;
    END IF;
    -- Only an owner who left: no ACTIVE membership here in a product role.
    IF EXISTS (
        SELECT 1 FROM public."TenantMembership" m
         WHERE m."tenantId" = v_tenant AND m."userId" = p_from_user_id AND m."status" = 'ACTIVE'
           AND m."role"::text NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST')
    ) THEN
        RETURN 0;
    END IF;
    UPDATE public."Task" t
       SET "visibleToUserId" = NULL
     WHERE t."tenantId" = v_tenant
       AND t."sourceModule" = 'CRM'
       AND t."visibleToUserId" = p_from_user_id
       AND EXISTS (
           SELECT 1 FROM public."TaskLink" l
             JOIN public."CrmAccount" a ON a."id" = l."entityId" AND a."tenantId" = v_tenant
            WHERE l."tenantId" = v_tenant AND l."taskId" = t."id" AND l."entityType" = 'ACCOUNT'
              AND l."entityId" = ANY (p_account_ids)
              AND a."visibility" = 'PRIVATE' AND a."ownerUserId" = p_from_user_id
       );
    GET DIAGNOSTICS v_released = ROW_COUNT;
    RETURN v_released;
END;
$$;

ALTER FUNCTION crm_release_departed_owner_tasks(TEXT, TEXT[]) OWNER TO app_crm_handover_definer;
REVOKE ALL ON FUNCTION crm_release_departed_owner_tasks(TEXT, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_release_departed_owner_tasks(TEXT, TEXT[]) TO app_user;

CREATE FUNCTION crm_keep_handed_over_tasks_private(p_to_user_id TEXT, p_account_ids TEXT[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_tenant  TEXT := NULLIF(current_setting('app.tenant_id', true), '');
    v_person  TEXT := NULLIF(current_setting('app.user_id', true), '');
    v_kept    INTEGER;
BEGIN
    IF v_tenant IS NULL OR v_person IS NULL OR p_to_user_id IS NULL THEN
        RETURN 0;
    END IF;
    IF NOT ('CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ','))) THEN
        RETURN 0;
    END IF;
    IF p_account_ids IS NULL OR cardinality(p_account_ids) = 0 OR cardinality(p_account_ids) > 500 THEN
        RETURN 0;
    END IF;
    -- Only to somebody who can still read them: an ACTIVE member in a product role.
    IF NOT EXISTS (
        SELECT 1 FROM public."TenantMembership" m
         WHERE m."tenantId" = v_tenant AND m."userId" = p_to_user_id AND m."status" = 'ACTIVE'
           AND m."role"::text NOT IN ('EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST')
    ) THEN
        RETURN 0;
    END IF;
    UPDATE public."Task" t
       SET "visibleToUserId" = p_to_user_id
     WHERE t."tenantId" = v_tenant
       AND t."sourceModule" = 'CRM'
       AND t."visibleToUserId" IS NULL
       AND EXISTS (
           SELECT 1 FROM public."TaskLink" l
             JOIN public."CrmAccount" a ON a."id" = l."entityId" AND a."tenantId" = v_tenant
            WHERE l."tenantId" = v_tenant AND l."taskId" = t."id" AND l."entityType" = 'ACCOUNT'
              AND l."entityId" = ANY (p_account_ids)
              AND a."visibility" = 'PRIVATE' AND a."ownerUserId" = p_to_user_id
       );
    GET DIAGNOSTICS v_kept = ROW_COUNT;
    RETURN v_kept;
END;
$$;

ALTER FUNCTION crm_keep_handed_over_tasks_private(TEXT, TEXT[]) OWNER TO app_crm_handover_definer;
REVOKE ALL ON FUNCTION crm_keep_handed_over_tasks_private(TEXT, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_keep_handed_over_tasks_private(TEXT, TEXT[]) TO app_user;
