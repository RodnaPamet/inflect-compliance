-- Inflect Business P02.2a (decision U23: one task engine across every module).
--
-- A task carries the module whose work it is. NULL is the legacy product's,
-- which is every task that exists today, so this migration changes what no
-- reader sees. A module's task, and its links, comments and watchers, are
-- shown only to a transaction whose request holds that module: the request's
-- held modules are bound as `app.held_modules` (comma-separated, transaction
-- local) by `runInTenantContext` and `runInTenantReadContext`. A transaction
-- that binds none (a job, `withTenantDb`) sees no module task: fail closed.
--
-- The policies are RESTRICTIVE, so they are ANDed with the table's permissive
-- `tenant_isolation` / `superuser_bypass` pair rather than ORed into it, and
-- they repeat the bypass term so the owning role keeps its view.

ALTER TABLE "Task" ADD COLUMN "sourceModule" "GrantedModule";

-- Set when the task is created, never changed: a module's task moved to the
-- legacy product (or another module) would be shown to whoever holds that one.
CREATE OR REPLACE FUNCTION task_source_module_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."sourceModule" IS DISTINCT FROM OLD."sourceModule" THEN
        RAISE EXCEPTION 'TASK_SOURCE_MODULE_FROZEN: a task''s module is set when it is created and never changed';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_source_module_frozen ON "Task";
CREATE TRIGGER task_source_module_frozen
    BEFORE UPDATE OF "sourceModule" ON "Task"
    FOR EACH ROW EXECUTE FUNCTION task_source_module_frozen();

DROP POLICY IF EXISTS module_visibility ON "Task";
CREATE POLICY module_visibility ON "Task"
    AS RESTRICTIVE
    FOR ALL
    USING (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ','))
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = ANY (string_to_array(current_setting('app.held_modules', true), ','))
    );

-- The task's children follow the task. The subquery reads "Task" under the
-- caller's own row policies, so a child of a task the caller cannot see is
-- invisible too, and cannot be written.
DROP POLICY IF EXISTS module_visibility ON "TaskLink";
CREATE POLICY module_visibility ON "TaskLink"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"))
    WITH CHECK (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"));

DROP POLICY IF EXISTS module_visibility ON "TaskComment";
CREATE POLICY module_visibility ON "TaskComment"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"))
    WITH CHECK (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"));

DROP POLICY IF EXISTS module_visibility ON "TaskWatcher";
CREATE POLICY module_visibility ON "TaskWatcher"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"))
    WITH CHECK (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"));
