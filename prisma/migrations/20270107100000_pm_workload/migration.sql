-- Islestone module A21a: capacity and time off (module map; Islestone's
-- migration 20261223120100_workload, its sub-phase 3.5a, same licensor; its
-- ADR 0013 and owner decisions 282 to 303), in the `pm` schema.
--
-- 1) Prisma's DDL: TenantWorkloadSettings (one per workspace, none being 40
--    hours a week), MemberCapacity (a member's hours a week from a Monday) and
--    TimeOff (one row per person and date), their indexes and foreign keys.
--    Capacity and time off cascade with the membership: a removed member's rows
--    go in the removal's own transaction.
-- 2) What Prisma cannot declare: the team link clears only its own column; the
--    CHECKs on minutes, the Monday and the versions; the type held to a
--    ciphertext's shape (decision 287), so no path stores it in plaintext.
-- 3) The time-off bell is in the app only (decision 300): a CHECK on the
--    members' choices.
-- 4) Grants. The settings row is never deleted by app_user; a future capacity
--    row and a date of time off are (a person's deletion is for good).
-- 5) Row-level security with the module-visibility policy.
--
-- The previous release reads none of these tables, and its preferences page
-- offers no choice for the new type. Each construct has a catalogue test
-- (tests/integration/pm-time-off.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."TenantWorkloadSettings" (
    "tenantId" TEXT NOT NULL,
    "defaultWeeklyMinutes" INTEGER NOT NULL DEFAULT 2400,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantWorkloadSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "pm"."MemberCapacity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "weeklyMinutes" INTEGER NOT NULL,
    "calendarTeamId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberCapacity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."TimeOff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "minutes" INTEGER,
    "offType" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TimeOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MemberCapacity_tenantId_calendarTeamId_idx" ON "pm"."MemberCapacity"("tenantId", "calendarTeamId");

-- CreateIndex
CREATE UNIQUE INDEX "MemberCapacity_tenantId_userId_effectiveFrom_key" ON "pm"."MemberCapacity"("tenantId", "userId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "MemberCapacity_id_tenantId_key" ON "pm"."MemberCapacity"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "TimeOff_tenantId_userId_day_key" ON "pm"."TimeOff"("tenantId", "userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "TimeOff_id_tenantId_key" ON "pm"."TimeOff"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."TenantWorkloadSettings" ADD CONSTRAINT "TenantWorkloadSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TimeOff" ADD CONSTRAINT "TimeOff_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."TimeOff" ADD CONSTRAINT "TimeOff_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A team deleted later clears only the capacity's calendar (decision 285): the
-- person counts on the workspace's again; tenantId is never touched.
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_calendarTeamId_tenantId_fkey" FOREIGN KEY ("calendarTeamId", "tenantId") REFERENCES "pm"."Team"("id", "tenantId") ON DELETE SET NULL ("calendarTeamId") ON UPDATE NO ACTION;

-- A week's capacity: 0 to 6,000 minutes (100 hours), the default's and a member's.
ALTER TABLE "pm"."TenantWorkloadSettings" ADD CONSTRAINT "TenantWorkloadSettings_weekly_minutes_range"
    CHECK ("defaultWeeklyMinutes" BETWEEN 0 AND 6000);
ALTER TABLE "pm"."TenantWorkloadSettings" ADD CONSTRAINT "TenantWorkloadSettings_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_weekly_minutes_range"
    CHECK ("weeklyMinutes" BETWEEN 0 AND 6000);
-- A row starts on a Monday, so a week has one capacity (decision 284).
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_effective_monday"
    CHECK (extract(isodow FROM "effectiveFrom") = 1);
ALTER TABLE "pm"."MemberCapacity" ADD CONSTRAINT "MemberCapacity_version_positive" CHECK ("version" >= 1);

-- Hours off on one date: 1 to 1,439 minutes, or NULL for the whole day (decision 286).
ALTER TABLE "pm"."TimeOff" ADD CONSTRAINT "TimeOff_minutes_range"
    CHECK ("minutes" IS NULL OR "minutes" BETWEEN 1 AND 1439);
-- The type is health data when it says Sick (decision 287): only ever stored as
-- the encryption extension's envelope.
ALTER TABLE "pm"."TimeOff" ADD CONSTRAINT "TimeOff_type_ciphertext"
    CHECK ("offType" ~ '^v[12]:');
ALTER TABLE "pm"."TimeOff" ADD CONSTRAINT "TimeOff_version_positive" CHECK ("version" >= 1);

-- ─── 3) The time-off bell is in the app only (decision 300) ───────
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" <> 'PM_TIME_OFF_CHANGED_BY_OTHER' OR "emailDelivery" = 'OFF');

-- ─── 4) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant DELETE.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantWorkloadSettings" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."TenantWorkloadSettings" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."MemberCapacity" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."TimeOff" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['TenantWorkloadSettings', 'MemberCapacity', 'TimeOff']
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
