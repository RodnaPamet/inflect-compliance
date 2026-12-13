-- Inflect Business P05.3 (decision U23: one task engine across every module).
--
-- Reminders of a module task's deadline.
--
-- 1. `TaskReminder`: one row per task, due version and channel. It is written
--    in the transaction of the task change that makes it due
--    (`usecases/task-reminders.ts`), so it is the notice's outbox: the
--    dispatcher sends it as the person it names, after reading the task again.
--    A moved deadline raises the task's due version, so the old version's
--    reminder can never fire; the unique key means a repeated dispatch writes
--    one notice. A module task's reminder is written only by that module's
--    transaction (`app.task_writer_module`, the same RESTRICTIVE rule as the
--    task's other children), and read only where the task itself may be read
--    (the child form of `module_visibility`, which reads "Task" under the
--    caller's own policies, `task_visible_to` included).
-- 2. External email stays off: the channel enum names EMAIL, and a CHECK
--    refuses any row but IN_APP until a migration lifts it.
-- 3. `UserNotificationPreference` gains the person's zone (Europe/Sofia until
--    they choose another) and their quiet hours.

-- ─── 1–2. Reminders ────────────────────────────────────────────────────────
CREATE TYPE "TaskReminderChannel" AS ENUM ('IN_APP', 'EMAIL');
CREATE TYPE "TaskReminderStatus" AS ENUM ('PENDING', 'SENT', 'CANCELLED', 'SKIPPED');

CREATE TABLE "TaskReminder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "dueVersion" INTEGER NOT NULL,
    "channel" "TaskReminderChannel" NOT NULL DEFAULT 'IN_APP',
    "sourceModule" "GrantedModule" NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "fireAt" TIMESTAMP(3) NOT NULL,
    "status" "TaskReminderStatus" NOT NULL DEFAULT 'PENDING',
    "outcome" TEXT,
    "settledAt" TIMESTAMP(3),
    "notificationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskReminder_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TaskReminder_tenantId_taskId_dueVersion_channel_key" ON "TaskReminder"("tenantId", "taskId", "dueVersion", "channel");
CREATE INDEX "TaskReminder_tenantId_status_fireAt_idx" ON "TaskReminder"("tenantId", "status", "fireAt");
CREATE INDEX "TaskReminder_status_fireAt_idx" ON "TaskReminder"("status", "fireAt");
CREATE INDEX "TaskReminder_tenantId_recipientUserId_status_idx" ON "TaskReminder"("tenantId", "recipientUserId", "status");

ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_taskId_tenantId_fkey" FOREIGN KEY ("taskId", "tenantId") REFERENCES "Task"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- External email stays off until a migration lifts this.
ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_in_app_only" CHECK ("channel" = 'IN_APP');
-- A waiting reminder is unsettled; a settled one says when, and why unless it was sent.
ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_settled_shape" CHECK (
    ("status" = 'PENDING' AND "settledAt" IS NULL AND "notificationId" IS NULL)
    OR ("status" = 'SENT' AND "settledAt" IS NOT NULL AND "outcome" IS NULL)
    OR ("status" IN ('CANCELLED', 'SKIPPED') AND "settledAt" IS NOT NULL AND "outcome" IS NOT NULL AND "notificationId" IS NULL)
);
ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_due_version_positive" CHECK ("dueVersion" >= 1);

-- A sent reminder is the record of its notice: it never moves again.
CREATE OR REPLACE FUNCTION task_reminder_sent_is_final() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" = 'SENT' THEN
        RAISE EXCEPTION 'TASK_REMINDER_SENT_IS_FINAL: a sent reminder does not change';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_reminder_sent_is_final ON "TaskReminder";
CREATE TRIGGER task_reminder_sent_is_final
    BEFORE UPDATE ON "TaskReminder"
    FOR EACH ROW EXECUTE FUNCTION task_reminder_sent_is_final();

-- The app never deletes a reminder: it leaves with its task.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "TaskReminder" TO app_user;
    END IF;
END
$$;

ALTER TABLE "TaskReminder" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TaskReminder" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TaskReminder";
CREATE POLICY tenant_isolation ON "TaskReminder" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "TaskReminder";
CREATE POLICY tenant_isolation_insert ON "TaskReminder" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "TaskReminder";
CREATE POLICY superuser_bypass ON "TaskReminder" USING (current_setting('role') != 'app_user');

-- Read where the task may be read: the subquery reads "Task" under the
-- caller's own row policies (the module held and readable, the private task's
-- one reader).
DROP POLICY IF EXISTS module_visibility ON "TaskReminder";
CREATE POLICY module_visibility ON "TaskReminder"
    AS RESTRICTIVE
    FOR ALL
    USING (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"))
    WITH CHECK (current_setting('role') != 'app_user' OR EXISTS (SELECT 1 FROM "Task" t WHERE t.id = "taskId"));

-- Written only by the task's module, named for the transaction.
DROP POLICY IF EXISTS module_task_writer_insert ON "TaskReminder";
CREATE POLICY module_task_writer_insert ON "TaskReminder"
    AS RESTRICTIVE
    FOR INSERT
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    );
DROP POLICY IF EXISTS module_task_writer_update ON "TaskReminder";
CREATE POLICY module_task_writer_update ON "TaskReminder"
    AS RESTRICTIVE
    FOR UPDATE
    USING (
        current_setting('role') != 'app_user'
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "sourceModule"::text = current_setting('app.task_writer_module', true)
    );

-- The reminder's module is its task's.
CREATE OR REPLACE FUNCTION task_reminder_module_is_task_module() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    task_module text;
BEGIN
    SELECT t."sourceModule"::text INTO task_module FROM "Task" t WHERE t.id = NEW."taskId" AND t."tenantId" = NEW."tenantId";
    IF task_module IS NULL OR task_module IS DISTINCT FROM NEW."sourceModule"::text THEN
        RAISE EXCEPTION 'TASK_REMINDER_MODULE_MISMATCH: a reminder is for a module task, under its module';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_reminder_module_is_task_module ON "TaskReminder";
CREATE TRIGGER task_reminder_module_is_task_module
    BEFORE INSERT OR UPDATE OF "taskId", "sourceModule", "tenantId" ON "TaskReminder"
    FOR EACH ROW EXECUTE FUNCTION task_reminder_module_is_task_module();

-- ─── 3. The person's zone and quiet hours ──────────────────────────────────
ALTER TABLE "UserNotificationPreference" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'Europe/Sofia';
ALTER TABLE "UserNotificationPreference" ADD COLUMN "quietHoursStartMinute" INTEGER;
ALTER TABLE "UserNotificationPreference" ADD COLUMN "quietHoursEndMinute" INTEGER;

ALTER TABLE "UserNotificationPreference" ADD CONSTRAINT "UserNotificationPreference_time_zone_named"
    CHECK (length("timeZone") BETWEEN 1 AND 64);
ALTER TABLE "UserNotificationPreference" ADD CONSTRAINT "UserNotificationPreference_quiet_hours_shape"
    CHECK (
        ("quietHoursStartMinute" IS NULL AND "quietHoursEndMinute" IS NULL)
        OR ("quietHoursStartMinute" BETWEEN 0 AND 1439
            AND "quietHoursEndMinute" BETWEEN 0 AND 1439
            AND "quietHoursStartMinute" <> "quietHoursEndMinute")
    );
