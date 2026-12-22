-- Inflect Business P22: a module task may be a GROUP's (owner decision
-- 2026-12-22: everybody who manages employment sees the steps a hire or a
-- leaver opens, not only whoever recorded it).
--
-- `Task.visibleToUserId` names one reader and `app.held_modules` admits
-- everybody who may read the module at all. ERP names no read key for its
-- tasks, so a step on an employment needs something between the two. That is
-- the audience: a closed list of codes, each decided from the request's own
-- permissions (`taskAudiencesOf`, src/lib/modules/task-audiences.ts) and bound
-- as `app.task_audiences` by `runInTenantContext`. A transaction that binds
-- none sees no such task: fail closed. The children (links, comments,
-- watchers, checklist items) follow the task through the existing
-- `module_visibility` subqueries.
--
--   ERP_HR             a person holding `erp_hr.manage`;
--   ERP_HR_RESTRICTED  the same person, holding `erp.payroll_view` as well:
--                      the steps of an employment that was restricted.
--
-- Nothing changes for a task that names no audience, and the owning role keeps
-- its view and its writes, as in every policy of the task engine.

ALTER TABLE "Task" ADD COLUMN "visibleToAudience" TEXT;

-- Each code belongs to one module. `IS NOT NULL` is asked as well, because a
-- CHECK admits a comparison with NULL.
ALTER TABLE "Task" ADD CONSTRAINT "Task_visible_to_audience_known"
    CHECK (
        "visibleToAudience" IS NULL
        OR (
            "sourceModule" IS NOT NULL
            AND "sourceModule" = 'ERP'
            AND "visibleToAudience" IN ('ERP_HR', 'ERP_HR_RESTRICTED')
        )
    );

DROP POLICY IF EXISTS task_audience ON "Task";
CREATE POLICY task_audience ON "Task"
    AS RESTRICTIVE
    FOR ALL
    USING (
        current_setting('role') != 'app_user'
        OR "visibleToAudience" IS NULL
        OR "visibleToAudience" = ANY (string_to_array(COALESCE(current_setting('app.task_audiences', true), ''), ','))
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "visibleToAudience" IS NULL
        OR "visibleToAudience" = ANY (string_to_array(COALESCE(current_setting('app.task_audiences', true), ''), ','))
    );
