-- Islestone module A19c: the PM module's time entries (module map;
-- Islestone's sub-phase 3.4b, same licensor; its ADR 0012 §2 and owner
-- decisions 260 to 267, 277 and 278), in the `pm` schema.
--
-- 1) Prisma's DDL: the TimeEntrySource enum and the TimeEntry table with its
--    three tenant-leading indexes and its foreign keys.
-- 2) What Prisma cannot declare: the work item's link clears only its own
--    column on a purge (decision 261); one running timer per person per
--    workspace (decision 262); the CHECKs on minutes, the timer and the
--    author (decision 267).
-- 3) The grants. An entry its person deletes is removed for good (decision
--    277), so `app_user` holds DELETE.
-- 4) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-time-entries.test.ts).
--
-- Nothing writes a TIMER entry before A19d. A20 adds the week's freeze
-- trigger and the frozen rate columns.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."TimeEntrySource" AS ENUM ('MANUAL', 'TIMER');

-- CreateTable
CREATE TABLE "pm"."TimeEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workItemId" TEXT,
    "projectId" TEXT NOT NULL,
    "workDate" DATE NOT NULL,
    "minutes" INTEGER,
    "timerStartedAt" TIMESTAMP(3),
    "source" "pm"."TimeEntrySource" NOT NULL,
    "billable" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TimeEntry_tenantId_userId_workDate_idx" ON "pm"."TimeEntry"("tenantId", "userId", "workDate");

-- CreateIndex
CREATE INDEX "TimeEntry_tenantId_workItemId_workDate_idx" ON "pm"."TimeEntry"("tenantId", "workItemId", "workDate");

-- CreateIndex
CREATE INDEX "TimeEntry_tenantId_projectId_workDate_idx" ON "pm"."TimeEntry"("tenantId", "projectId", "workDate");

-- CreateIndex
CREATE UNIQUE INDEX "TimeEntry_id_tenantId_key" ON "pm"."TimeEntry"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A purged item leaves its entries, which then read "Deleted item" (decision
-- 261): the link clears its own column, never tenantId.
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE SET NULL ("workItemId") ON UPDATE NO ACTION;

-- One running timer per person per workspace (decision 262).
CREATE UNIQUE INDEX "TimeEntry_one_timer_per_person" ON "pm"."TimeEntry"("tenantId", "userId") WHERE "minutes" IS NULL;

-- Minutes, to the minute (decision 264): 1 to 1,440, NULL only while timing.
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_minutes_range"
    CHECK ("minutes" IS NULL OR "minutes" BETWEEN 1 AND 1440);
-- A timer's start is set exactly on TIMER entries, and only a timer runs.
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_timer_started_iff_timer"
    CHECK (("source" = 'TIMER') = ("timerStartedAt" IS NOT NULL));
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_running_is_timer"
    CHECK ("minutes" IS NOT NULL OR "source" = 'TIMER');
-- Nobody records time for someone else (decision 267).
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_own_time"
    CHECK ("createdByUserId" = "userId");
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_version_positive" CHECK ("version" >= 1);

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."TimeEntry" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['TimeEntry']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
