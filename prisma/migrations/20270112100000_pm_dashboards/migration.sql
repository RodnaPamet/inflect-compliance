-- Islestone module A23b: dashboards (module map; Islestone's migration
-- 20261229120000_dashboards, its sub-phase 3.6d, same licensor; its ADR 0014 and
-- owner decisions 326 to 329), in the `pm` schema.
--
-- 1) Prisma's DDL: Dashboard, a page of analytics widgets, PERSONAL (its
--    creator's) or SHARED. `createdByUserId` is an actor stamp with no key:
--    removing a member deletes their personal dashboards in the removal's
--    transaction, and a shared one keeps the stamp ("Created by a former
--    member"). `version` is the dashboard's `If-Match`. DashboardWidget, one
--    chart or figure with its configuration and its place on the grid, goes
--    with its dashboard.
-- 2) What Prisma cannot declare: the CHECKs on the lengths, the version, the
--    grid's bounds and the configuration.
-- 3) Grants.
-- 4) Row-level security with the module-visibility policy.
--
-- The previous release reads neither table. Each construct has a catalogue test
-- (tests/integration/pm-dashboards.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."DashboardVisibility" AS ENUM ('PERSONAL', 'SHARED');

-- CreateEnum
CREATE TYPE "pm"."DashboardWidgetType" AS ENUM ('COUNTS', 'THROUGHPUT', 'CYCLE_TIME', 'LEAD_TIME', 'CUMULATIVE_FLOW', 'BURN_UP', 'FORECAST', 'TIME_WAITING');

-- CreateTable
CREATE TABLE "pm"."Dashboard" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "visibility" "pm"."DashboardVisibility" NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dashboard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."DashboardWidget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dashboardId" TEXT NOT NULL,
    "type" "pm"."DashboardWidgetType" NOT NULL,
    "title" TEXT,
    "configJson" JSONB NOT NULL,
    "x" INTEGER NOT NULL,
    "y" INTEGER NOT NULL,
    "w" INTEGER NOT NULL,
    "h" INTEGER NOT NULL,

    CONSTRAINT "DashboardWidget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Dashboard_tenantId_createdByUserId_idx" ON "pm"."Dashboard"("tenantId", "createdByUserId");

-- CreateIndex
CREATE INDEX "Dashboard_tenantId_visibility_idx" ON "pm"."Dashboard"("tenantId", "visibility");

-- CreateIndex
CREATE UNIQUE INDEX "Dashboard_id_tenantId_key" ON "pm"."Dashboard"("id", "tenantId");

-- CreateIndex
CREATE INDEX "DashboardWidget_tenantId_dashboardId_idx" ON "pm"."DashboardWidget"("tenantId", "dashboardId");

-- CreateIndex
CREATE UNIQUE INDEX "DashboardWidget_id_tenantId_key" ON "pm"."DashboardWidget"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."Dashboard" ADD CONSTRAINT "Dashboard_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."DashboardWidget" ADD CONSTRAINT "DashboardWidget_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."DashboardWidget" ADD CONSTRAINT "DashboardWidget_dashboardId_tenantId_fkey" FOREIGN KEY ("dashboardId", "tenantId") REFERENCES "pm"."Dashboard"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A name of 1 to 80 characters and a version of 1 or more.
ALTER TABLE "pm"."Dashboard" ADD CONSTRAINT "Dashboard_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 80);
ALTER TABLE "pm"."Dashboard" ADD CONSTRAINT "Dashboard_version_positive"
    CHECK ("version" >= 1);

-- A title of at most 120 characters (NULL: the type's default), the grid's
-- bounds, and a configuration that is a JSON object.
ALTER TABLE "pm"."DashboardWidget" ADD CONSTRAINT "DashboardWidget_title_length"
    CHECK ("title" IS NULL OR char_length("title") BETWEEN 1 AND 120);
ALTER TABLE "pm"."DashboardWidget" ADD CONSTRAINT "DashboardWidget_grid_bounds"
    CHECK ("x" BETWEEN 0 AND 47 AND "y" BETWEEN 0 AND 47 AND "w" BETWEEN 1 AND 12 AND "h" BETWEEN 1 AND 24);
ALTER TABLE "pm"."DashboardWidget" ADD CONSTRAINT "DashboardWidget_config_object"
    CHECK (jsonb_typeof("configJson") = 'object');

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Dashboard" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."DashboardWidget" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Dashboard', 'DashboardWidget']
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
