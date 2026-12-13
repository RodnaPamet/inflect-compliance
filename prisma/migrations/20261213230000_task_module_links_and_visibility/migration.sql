-- Inflect Business P05.1a (decision U23: one task engine across every module).
--
-- Deploy 1 of 2 for CRM tasks: everything a reader needs, before any writer
-- exists. Nothing here changes what a legacy task shows or who may change it:
-- every rule below names a module task (`sourceModule` set), and nothing
-- writes the new link types or the new column until deploy 2 ships CRM's
-- task writer (with the rule that a module task is written only by its
-- module).
--
-- 1. Two link types a CRM task carries, ACCOUNT and DEAL. A Prisma client
--    meeting an enum value it was not generated with fails the whole read, so
--    the values ship a deploy before anything writes them.
-- 2. `Task.visibleToUserId`: a module task on a record private to its owner is
--    that person's alone. The RESTRICTIVE policy `task_visible_to` hides it
--    from everybody else, the workspace's OWNER included, on every read path:
--    `runInTenantContext` binds the request's user as `app.user_id`. A
--    transaction that binds none (a job, `withTenantDb`) sees no such task:
--    fail closed. The children follow the task through the existing
--    `module_visibility` subqueries.
--
-- Who may read a module's tasks narrows in the application, not here: the
-- request binds as `app.held_modules` only the held modules whose view key
-- the person holds (`modulesReadableBy`), so `module_visibility` hides CRM's
-- tasks from somebody without `crm.view`.
--
-- The owning role keeps its view and its writes (`current_setting('role') !=
-- 'app_user'`), as in every policy of the task engine: migrations, the tenant
-- purge and erasure run as the owner.

ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'ACCOUNT';
ALTER TYPE "TaskLinkEntityType" ADD VALUE IF NOT EXISTS 'DEAL';

ALTER TABLE "Task" ADD COLUMN "visibleToUserId" TEXT;

-- Only a module task is ever restricted to one person: a legacy task reads as
-- it always has.
ALTER TABLE "Task" ADD CONSTRAINT "Task_visible_to_only_on_module_task"
    CHECK ("visibleToUserId" IS NULL OR "sourceModule" IS NOT NULL);

CREATE INDEX "Task_tenantId_visibleToUserId_idx" ON "Task"("tenantId", "visibleToUserId");

DROP POLICY IF EXISTS task_visible_to ON "Task";
CREATE POLICY task_visible_to ON "Task"
    AS RESTRICTIVE
    FOR ALL
    USING (
        current_setting('role') != 'app_user'
        OR "visibleToUserId" IS NULL
        OR "visibleToUserId" = current_setting('app.user_id', true)
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "visibleToUserId" IS NULL
        OR "visibleToUserId" = current_setting('app.user_id', true)
    );
