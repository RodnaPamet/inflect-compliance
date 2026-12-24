-- Islestone module A14: the PM module's working calendars (module map;
-- Islestone's sub-phase 3.1a, same licensor; its owner decisions 189 to 193
-- and ADR 0010 §5), in the `pm` schema.
--
-- 1) Prisma's DDL for WorkingCalendar (a workspace's or a team's) and its
--    WorkingCalendarHoliday rows.
-- 2) What Prisma cannot declare: one workspace calendar per workspace and one
--    calendar per team (partial uniques), the working weekdays (a non-empty,
--    ascending, unique set of ISO weekdays 1 to 7), and the lengths of the
--    names and the time zone.
-- 3) The grants. A team's calendar is removed and a holiday deleted, so
--    `app_user` holds DELETE on both tables.
-- 4) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test
-- (tests/integration/pm-working-calendars.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."WorkingCalendar" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "teamId" TEXT,
    "name" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "workingWeekdays" INTEGER[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkingCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkingCalendarHoliday" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkingCalendarHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkingCalendar_tenantId_teamId_idx" ON "pm"."WorkingCalendar"("tenantId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkingCalendar_id_tenantId_key" ON "pm"."WorkingCalendar"("id", "tenantId");

-- CreateIndex
CREATE INDEX "WorkingCalendarHoliday_tenantId_calendarId_day_idx" ON "pm"."WorkingCalendarHoliday"("tenantId", "calendarId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "WorkingCalendarHoliday_calendarId_day_key" ON "pm"."WorkingCalendarHoliday"("calendarId", "day");

-- AddForeignKey
ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_teamId_tenantId_fkey" FOREIGN KEY ("teamId", "tenantId") REFERENCES "pm"."Team"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkingCalendarHoliday" ADD CONSTRAINT "WorkingCalendarHoliday_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkingCalendarHoliday" ADD CONSTRAINT "WorkingCalendarHoliday_calendarId_tenantId_fkey" FOREIGN KEY ("calendarId", "tenantId") REFERENCES "pm"."WorkingCalendar"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- One workspace calendar per workspace, one calendar per team.
CREATE UNIQUE INDEX "WorkingCalendar_one_workspace_calendar" ON "pm"."WorkingCalendar"("tenantId") WHERE "teamId" IS NULL;
CREATE UNIQUE INDEX "WorkingCalendar_one_per_team" ON "pm"."WorkingCalendar"("tenantId", "teamId") WHERE "teamId" IS NOT NULL;

-- A set of ISO weekdays: non-empty, each 1 to 7, ascending and unique (the
-- usecase sorts and de-duplicates before it writes).
CREATE OR REPLACE FUNCTION "pm"."working_calendar_weekdays_valid"(days integer[]) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT days IS NOT NULL
       AND cardinality(days) BETWEEN 1 AND 7
       AND array_position(days, NULL) IS NULL
       AND days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
       AND days = ARRAY(SELECT DISTINCT d FROM unnest(days) AS d ORDER BY d)
$$;

ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_working_weekdays"
    CHECK ("pm"."working_calendar_weekdays_valid"("workingWeekdays"));
ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_time_zone_length"
    CHECK (char_length("timeZone") BETWEEN 1 AND 64);
ALTER TABLE "pm"."WorkingCalendar" ADD CONSTRAINT "WorkingCalendar_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."WorkingCalendarHoliday" ADD CONSTRAINT "WorkingCalendarHoliday_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 80);

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkingCalendar", "pm"."WorkingCalendarHoliday" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkingCalendar', 'WorkingCalendarHoliday']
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
