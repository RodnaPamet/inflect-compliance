-- Inflect Business P05.1b (decision U23: one task engine across every module).
--
-- Deploy 2 of 2 for CRM tasks: the writers. P05.1a shipped everything a
-- reader needs (the ACCOUNT and DEAL link types, `Task.visibleToUserId`, the
-- policy `task_visible_to`); this adds what CRM's task commands write, and
-- the rule that a module's task is written only by its module.
--
-- 1. A module's task is written only by that module. CRM records a
--    completion, a reassignment or a cancellation on the account's timeline
--    in the same transaction; a generic task write would skip it. The Platform
--    writer (`usecases/task-module.ts`) names the module for its transaction
--    as `app.task_writer_module`, and these RESTRICTIVE policies refuse every
--    other insert, update or delete of a module task and its children. A
--    legacy task (`sourceModule` NULL) is untouched.
-- 2. `Task.version` and `Task.dueVersion`, raised by a trigger, never by a
--    caller: every change raises `version` (a module's commands name the
--    version they read), and a change of the deadline raises `dueVersion`
--    (P05.3 keys a reminder on task, due version and channel, so a moved
--    deadline can never fire the old one's reminder).
-- 3. A date-only deadline is a date: `dueOn` (a `date`) in `dueTimeZone`
--    (IANA). `dueAt` then holds that day's last millisecond in that zone, so
--    every reader comparing `dueAt` with now agrees with the date. A timed
--    deadline keeps its instant in `dueAt` and the zone it was set in.
-- 4. `Task.createKey` / `createFingerprint`: a module's create command is
--    retried under its idempotency key and returns the first task.
-- 5. `CrmPrivateNote`: a note one seller keeps for themselves about an account
--    or a deal, apart from the shared timeline. Only its author reads,
--    changes or deletes it, whatever their role (RESTRICTIVE policy against
--    `app.user_id`). A transaction naming no person sees none.
-- 6. A task's timeline fact is recorded once per version: a completion, a
--    reopening, a reassignment, a cancellation or a reschedule cannot be
--    written twice for the same change.

-- ─── 2–4. Task columns ─────────────────────────────────────────────────────
ALTER TABLE "Task" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Task" ADD COLUMN "dueVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Task" ADD COLUMN "dueOn" DATE;
ALTER TABLE "Task" ADD COLUMN "dueTimeZone" TEXT;
ALTER TABLE "Task" ADD COLUMN "createKey" TEXT;
ALTER TABLE "Task" ADD COLUMN "createFingerprint" TEXT;

CREATE UNIQUE INDEX "Task_tenantId_createKey_key" ON "Task"("tenantId", "createKey");

-- A date-only deadline carries its zone and the instant it ends at; a zone
-- belongs to a deadline.
ALTER TABLE "Task" ADD CONSTRAINT "Task_due_on_has_instant_and_zone"
    CHECK ("dueOn" IS NULL OR ("dueAt" IS NOT NULL AND "dueTimeZone" IS NOT NULL));
ALTER TABLE "Task" ADD CONSTRAINT "Task_due_zone_has_instant"
    CHECK ("dueTimeZone" IS NULL OR "dueAt" IS NOT NULL);

CREATE OR REPLACE FUNCTION task_versions_bump() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW."version" := OLD."version" + 1;
    IF NEW."dueAt" IS DISTINCT FROM OLD."dueAt"
        OR NEW."dueOn" IS DISTINCT FROM OLD."dueOn"
        OR NEW."dueTimeZone" IS DISTINCT FROM OLD."dueTimeZone" THEN
        NEW."dueVersion" := OLD."dueVersion" + 1;
    ELSE
        NEW."dueVersion" := OLD."dueVersion";
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_versions_bump ON "Task";
CREATE TRIGGER task_versions_bump
    BEFORE UPDATE ON "Task"
    FOR EACH ROW EXECUTE FUNCTION task_versions_bump();

-- ─── 1. A module task is written only by its module ────────────────────────
-- Writes to a module task: only its own module, named for the transaction.
DROP POLICY IF EXISTS module_task_writer_insert ON "Task";
CREATE POLICY module_task_writer_insert ON "Task"
    AS RESTRICTIVE
    FOR INSERT
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    );

DROP POLICY IF EXISTS module_task_writer_update ON "Task";
CREATE POLICY module_task_writer_update ON "Task"
    AS RESTRICTIVE
    FOR UPDATE
    USING (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    );

DROP POLICY IF EXISTS module_task_writer_delete ON "Task";
CREATE POLICY module_task_writer_delete ON "Task"
    AS RESTRICTIVE
    FOR DELETE
    USING (
        current_setting('role') != 'app_user'
        OR "sourceModule" IS NULL
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    );

-- A child of a module task is written only by the task's module. The
-- subquery reads "Task" under the caller's own row policies.
DO $$
DECLARE
    child text;
BEGIN
    FOREACH child IN ARRAY ARRAY['TaskLink', 'TaskComment', 'TaskWatcher'] LOOP
        EXECUTE format('DROP POLICY IF EXISTS module_task_writer_insert ON %I', child);
        EXECUTE format(
            'CREATE POLICY module_task_writer_insert ON %I AS RESTRICTIVE FOR INSERT WITH CHECK ('
            || 'current_setting(''role'') != ''app_user'' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId" '
            || 'AND (t."sourceModule" IS NULL OR t."sourceModule"::text = current_setting(''app.task_writer_module'', true))))',
            child
        );
        EXECUTE format('DROP POLICY IF EXISTS module_task_writer_update ON %I', child);
        EXECUTE format(
            'CREATE POLICY module_task_writer_update ON %I AS RESTRICTIVE FOR UPDATE USING ('
            || 'current_setting(''role'') != ''app_user'' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId" '
            || 'AND (t."sourceModule" IS NULL OR t."sourceModule"::text = current_setting(''app.task_writer_module'', true))))',
            child
        );
        EXECUTE format('DROP POLICY IF EXISTS module_task_writer_delete ON %I', child);
        EXECUTE format(
            'CREATE POLICY module_task_writer_delete ON %I AS RESTRICTIVE FOR DELETE USING ('
            || 'current_setting(''role'') != ''app_user'' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId" '
            || 'AND (t."sourceModule" IS NULL OR t."sourceModule"::text = current_setting(''app.task_writer_module'', true))))',
            child
        );
    END LOOP;
END
$$;

-- ─── 5. Private notes ──────────────────────────────────────────────────────
CREATE TABLE "CrmPrivateNote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "dealId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPrivateNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmPrivateNote_tenantId_authorUserId_accountId_createdAt_idx" ON "CrmPrivateNote"("tenantId", "authorUserId", "accountId", "createdAt");
CREATE INDEX "CrmPrivateNote_tenantId_accountId_idx" ON "CrmPrivateNote"("tenantId", "accountId");
CREATE INDEX "CrmPrivateNote_tenantId_dealId_idx" ON "CrmPrivateNote"("tenantId", "dealId");

ALTER TABLE "CrmPrivateNote" ADD CONSTRAINT "CrmPrivateNote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrmPrivateNote" ADD CONSTRAINT "CrmPrivateNote_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
-- NO ACTION, not RESTRICT: a tenant's cascade removes the deal and the note in
-- one statement, and NO ACTION checks only at its end.
ALTER TABLE "CrmPrivateNote" ADD CONSTRAINT "CrmPrivateNote_tenantId_dealId_fkey" FOREIGN KEY ("tenantId", "dealId") REFERENCES "CrmDeal"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "CrmPrivateNote" TO app_user;
    END IF;
END
$$;

ALTER TABLE "CrmPrivateNote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CrmPrivateNote" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CrmPrivateNote";
CREATE POLICY tenant_isolation ON "CrmPrivateNote" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "CrmPrivateNote";
CREATE POLICY tenant_isolation_insert ON "CrmPrivateNote" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "CrmPrivateNote";
CREATE POLICY superuser_bypass ON "CrmPrivateNote" USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "CrmPrivateNote";
CREATE POLICY module_visibility ON "CrmPrivateNote"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'CRM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
-- Its author's alone, an OWNER included, on every verb.
DROP POLICY IF EXISTS crm_private_note_author ON "CrmPrivateNote";
CREATE POLICY crm_private_note_author ON "CrmPrivateNote"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR "authorUserId" = current_setting('app.user_id', true))
    WITH CHECK (current_setting('role') != 'app_user' OR "authorUserId" = current_setting('app.user_id', true));

-- Which of these accounts carry somebody's private note: the import reversal
-- (P03.3) keeps a created account that anybody has worked on, and a private
-- note is work its reverser cannot see. Answers the existence only, for the
-- transaction's own workspace.
CREATE OR REPLACE FUNCTION crm_accounts_with_private_notes(p_tenant_id TEXT, p_account_ids TEXT[])
RETURNS SETOF TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_tenant_id IS NULL OR current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id THEN
        RETURN;
    END IF;
    RETURN QUERY
        SELECT DISTINCT n."accountId" FROM "CrmPrivateNote" n
         WHERE n."tenantId" = p_tenant_id AND n."accountId" = ANY (p_account_ids);
END;
$$;

-- ─── 6. One timeline fact of each kind per task version ────────────────────
CREATE UNIQUE INDEX "CrmTimelineEvent_one_task_fact_per_version"
    ON "CrmTimelineEvent"("tenantId", ("dataJson"->>'taskId'), ("dataJson"->>'taskVersion'), "kind")
    WHERE "kind" IN ('TASK_CREATED', 'TASK_COMPLETED', 'TASK_REOPENED', 'TASK_CANCELLED', 'TASK_REASSIGNED', 'TASK_RESCHEDULED');
