-- Islestone module A20b: billable rates and their totals (module map; Islestone's
-- migration 20261224120100_billable_rates, its sub-phase 3.4d, same licensor; its
-- ADR 0012 §6 and owner decisions 271 to 274), in the `pm` schema.
--
-- 1) Prisma's DDL: `BillableRate`, a rate at one level (the workspace, a
--    project, a member) in force from its date until the scope's next row, NULL
--    being "no rate at this level from this date" (decision 272), in whole minor
--    units, protected by `pm_time.rates`; `Project.timeBillableByDefault`
--    (decision 271); `TenantTimeSettings.currency`, one per workspace;
--    `TimeEntry.frozenRateMinor` / `frozenRateLevel`, the rate a billable entry
--    of an approved week was approved at (decision 273).
-- 2) What Prisma cannot declare: one rate per level, scope and date with NULLs
--    colliding; the CHECKs.
-- 3) The freeze's trigger (A20a) admits the approval's stamp and the
--    reopening's clear, every other column unchanged.
-- 4) Grants: a rate whose date has not come may be removed, so `app_user` holds
--    DELETE.
-- 5) Row-level security with the module-visibility policy.
--
-- The previous release never reads the new columns or table, and inserts entries
-- without frozen rates (allowed by every CHECK here).
-- Each construct has a catalogue test (tests/integration/pm-billable-rates.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."BillableRateLevel" AS ENUM ('WORKSPACE', 'PROJECT', 'MEMBER');

-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN "timeBillableByDefault" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "pm"."TenantTimeSettings" ADD COLUMN "currency" TEXT;

-- AlterTable
ALTER TABLE "pm"."TimeEntry" ADD COLUMN "frozenRateLevel" "pm"."BillableRateLevel",
ADD COLUMN "frozenRateMinor" INTEGER;

-- CreateTable
CREATE TABLE "pm"."BillableRate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "level" "pm"."BillableRateLevel" NOT NULL,
    "projectId" TEXT,
    "userId" TEXT,
    "hourlyRateMinor" INTEGER,
    "effectiveFrom" DATE NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillableRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillableRate_tenantId_level_effectiveFrom_idx" ON "pm"."BillableRate"("tenantId", "level", "effectiveFrom");

-- CreateIndex
CREATE INDEX "BillableRate_tenantId_projectId_effectiveFrom_idx" ON "pm"."BillableRate"("tenantId", "projectId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "BillableRate_tenantId_userId_effectiveFrom_idx" ON "pm"."BillableRate"("tenantId", "userId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "BillableRate_id_tenantId_key" ON "pm"."BillableRate"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."BillableRate" ADD CONSTRAINT "BillableRate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."BillableRate" ADD CONSTRAINT "BillableRate_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."BillableRate" ADD CONSTRAINT "BillableRate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- One rate per level, scope and date; a workspace row names neither scope, so
-- NULLs must collide (Prisma declares the index; it cannot say NULLS NOT DISTINCT).
CREATE UNIQUE INDEX "BillableRate_tenantId_level_projectId_userId_effectiveFrom_key" ON "pm"."BillableRate"("tenantId", "level", "projectId", "userId", "effectiveFrom") NULLS NOT DISTINCT;

-- The level names its scope: the workspace's names neither, a project's only its
-- project, a member's only its person.
ALTER TABLE "pm"."BillableRate" ADD CONSTRAINT "BillableRate_scope_of_level"
    CHECK (("level" = 'WORKSPACE' AND "projectId" IS NULL AND "userId" IS NULL)
        OR ("level" = 'PROJECT' AND "projectId" IS NOT NULL AND "userId" IS NULL)
        OR ("level" = 'MEMBER' AND "userId" IS NOT NULL AND "projectId" IS NULL));
ALTER TABLE "pm"."BillableRate" ADD CONSTRAINT "BillableRate_rate_range"
    CHECK ("hourlyRateMinor" IS NULL OR "hourlyRateMinor" BETWEEN 0 AND 2000000000);

ALTER TABLE "pm"."TenantTimeSettings" ADD CONSTRAINT "TenantTimeSettings_currency_iso"
    CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');

ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_frozen_rate_whole"
    CHECK (("frozenRateMinor" IS NULL) = ("frozenRateLevel" IS NULL));
ALTER TABLE "pm"."TimeEntry" ADD CONSTRAINT "TimeEntry_frozen_rate_billable"
    CHECK ("frozenRateMinor" IS NULL OR ("billable" AND "frozenRateMinor" BETWEEN 0 AND 2000000000));

-- ─── 3) The freeze admits the approval's stamp ────────────────────
-- As 20270104100000_pm_timesheets, with the frozen rates in every column list and
-- one more admitted write: the frozen rates set or cleared, every other column
-- unchanged (the approval stamps them in the week it approves; the reopening
-- clears them).
CREATE OR REPLACE FUNCTION "pm"."time_entry_week_frozen"() RETURNS trigger
LANGUAGE plpgsql VOLATILE AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- Only the workspace's deletion cascades into TimeEntry (the person is
        -- RESTRICT, the project NO ACTION): it passes every week, and so does
        -- the purge of a deleted workspace, table by table.
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        PERFORM "pm"."time_entry_assert_week_open"(OLD."tenantId", OLD."userId", OLD."workDate");
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        -- The key rotations' re-wrap: one ciphertext of the description for
        -- another, every other column unchanged.
        IF NEW."description" IS DISTINCT FROM OLD."description"
           AND OLD."description" ~ '^v[0-9]+:' AND NEW."description" ~ '^v[0-9]+:'
           AND (NEW."id", NEW."tenantId", NEW."userId", NEW."workItemId", NEW."projectId", NEW."workDate", NEW."minutes",
                NEW."timerStartedAt", NEW."source", NEW."billable", NEW."frozenRateMinor", NEW."frozenRateLevel",
                NEW."version", NEW."createdByUserId", NEW."createdAt")
               IS NOT DISTINCT FROM
               (OLD."id", OLD."tenantId", OLD."userId", OLD."workItemId", OLD."projectId", OLD."workDate", OLD."minutes",
                OLD."timerStartedAt", OLD."source", OLD."billable", OLD."frozenRateMinor", OLD."frozenRateLevel",
                OLD."version", OLD."createdByUserId", OLD."createdAt") THEN
            RETURN NEW;
        END IF;
        -- The purge's clearing of the item link (decision 261: the entry
        -- outlives its item), every other column unchanged.
        IF OLD."workItemId" IS NOT NULL AND NEW."workItemId" IS NULL
           AND (NEW."id", NEW."tenantId", NEW."userId", NEW."projectId", NEW."workDate", NEW."minutes", NEW."timerStartedAt",
                NEW."source", NEW."billable", NEW."description", NEW."frozenRateMinor", NEW."frozenRateLevel",
                NEW."version", NEW."createdByUserId", NEW."createdAt")
               IS NOT DISTINCT FROM
               (OLD."id", OLD."tenantId", OLD."userId", OLD."projectId", OLD."workDate", OLD."minutes", OLD."timerStartedAt",
                OLD."source", OLD."billable", OLD."description", OLD."frozenRateMinor", OLD."frozenRateLevel",
                OLD."version", OLD."createdByUserId", OLD."createdAt") THEN
            RETURN NEW;
        END IF;
        -- The approval's stamp of the frozen rates, or the reopening's clear
        -- (decision 273), every other column unchanged.
        IF (NEW."frozenRateMinor", NEW."frozenRateLevel") IS DISTINCT FROM (OLD."frozenRateMinor", OLD."frozenRateLevel")
           AND (NEW."id", NEW."tenantId", NEW."userId", NEW."workItemId", NEW."projectId", NEW."workDate", NEW."minutes",
                NEW."timerStartedAt", NEW."source", NEW."billable", NEW."description", NEW."version",
                NEW."createdByUserId", NEW."createdAt")
               IS NOT DISTINCT FROM
               (OLD."id", OLD."tenantId", OLD."userId", OLD."workItemId", OLD."projectId", OLD."workDate", OLD."minutes",
                OLD."timerStartedAt", OLD."source", OLD."billable", OLD."description", OLD."version",
                OLD."createdByUserId", OLD."createdAt") THEN
            RETURN NEW;
        END IF;
        PERFORM "pm"."time_entry_assert_week_open"(OLD."tenantId", OLD."userId", OLD."workDate");
        IF NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW."workDate" IS DISTINCT FROM OLD."workDate" THEN
            PERFORM "pm"."time_entry_assert_week_open"(NEW."tenantId", NEW."userId", NEW."workDate");
        END IF;
        RETURN NEW;
    END IF;

    PERFORM "pm"."time_entry_assert_week_open"(NEW."tenantId", NEW."userId", NEW."workDate");
    RETURN NEW;
END;
$$;

-- ─── 4) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."BillableRate" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['BillableRate']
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
