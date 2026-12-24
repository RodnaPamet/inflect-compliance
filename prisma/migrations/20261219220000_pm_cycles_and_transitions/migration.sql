-- The PM module's cycles, cycle schedules and the work-item transition record
-- (Islestone module A6a; Islestone's migrations
-- `20261121120000_cycles_and_transitions` and
-- `20261226120000_transition_from_state_category`, same licensor), in the
-- `pm` schema (owner decision 808).
--
-- 1) Prisma's DDL for the enum, the three tables and WorkItem.cycleId with
--    its composite FK and index.
-- 2) Grants: app_user holds SELECT only on WorkItemTransition, whose one
--    writer is the trigger of section 5.
-- 3) Row-level security on the three tables, with the module's RESTRICTIVE
--    `module_visibility` policy.
-- 4) The cycle CHECKs and the no-overlap exclusion constraint.
-- 5) The transition trigger, recording the category before each change, and
--    the record's two partial indexes (completions, creations).
-- Each construct has a catalogue test (tests/integration/pm-cycles.test.ts).

-- btree_gist gives the exclusion constraint its equality on text columns. It
-- is a trusted extension (contrib, PostgreSQL 13+), as pg_trgm is.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "pm"."CycleRollover" AS ENUM ('NEXT_CYCLE', 'NO_CYCLE');

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN "cycleId" TEXT;

-- CreateTable
CREATE TABLE "pm"."CycleSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lengthWeeks" INTEGER NOT NULL DEFAULT 2,
    "firstStartsOn" DATE NOT NULL,
    "upcomingCount" INTEGER NOT NULL DEFAULT 2,
    "rollover" "pm"."CycleRollover" NOT NULL DEFAULT 'NEXT_CYCLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CycleSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."Cycle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "fromSchedule" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkItemTransition" (
    "id" BIGSERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "stateId" TEXT NOT NULL,
    "stateCategory" "pm"."WorkflowStateCategory" NOT NULL,
    "fromStateCategory" "pm"."WorkflowStateCategory",
    "cycleId" TEXT,
    "deleted" BOOLEAN NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemTransition_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CycleSchedule_tenantId_teamId_idx" ON "pm"."CycleSchedule"("tenantId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "CycleSchedule_teamId_tenantId_key" ON "pm"."CycleSchedule"("teamId", "tenantId");

-- CreateIndex
CREATE INDEX "Cycle_tenantId_teamId_startsOn_idx" ON "pm"."Cycle"("tenantId", "teamId", "startsOn");

-- CreateIndex
CREATE INDEX "Cycle_tenantId_completedAt_endsOn_idx" ON "pm"."Cycle"("tenantId", "completedAt", "endsOn");

-- CreateIndex
CREATE UNIQUE INDEX "Cycle_id_tenantId_key" ON "pm"."Cycle"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Cycle_id_teamId_tenantId_key" ON "pm"."Cycle"("id", "teamId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Cycle_tenantId_teamId_number_key" ON "pm"."Cycle"("tenantId", "teamId", "number");

-- CreateIndex
CREATE INDEX "WorkItemTransition_tenantId_cycleId_workItemId_idx" ON "pm"."WorkItemTransition"("tenantId", "cycleId", "workItemId");

-- CreateIndex
CREATE INDEX "WorkItemTransition_tenantId_workItemId_at_idx" ON "pm"."WorkItemTransition"("tenantId", "workItemId", "at");

-- CreateIndex
CREATE INDEX "WorkItemTransition_tenantId_projectId_at_idx" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_cycleId_stateCategory_idx" ON "pm"."WorkItem"("tenantId", "cycleId", "stateCategory");

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_cycleId_teamId_tenantId_fkey" FOREIGN KEY ("cycleId", "teamId", "tenantId") REFERENCES "pm"."Cycle"("id", "teamId", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."CycleSchedule" ADD CONSTRAINT "CycleSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CycleSchedule" ADD CONSTRAINT "CycleSchedule_teamId_tenantId_fkey" FOREIGN KEY ("teamId", "tenantId") REFERENCES "pm"."Team"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Cycle" ADD CONSTRAINT "Cycle_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Cycle" ADD CONSTRAINT "Cycle_teamId_tenantId_fkey" FOREIGN KEY ("teamId", "tenantId") REFERENCES "pm"."Team"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTransition" ADD CONSTRAINT "WorkItemTransition_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Grants ────────────────────────────────────────────────────
--
-- Cycles and schedules are ordinary rows. Transitions are written only by
-- `pm.work_item_transition_record` (SECURITY DEFINER, section 5): app_user
-- may read them and nothing else, so no request can forge, change or remove
-- one. The REVOKE is explicit because a database's default privileges may
-- already have granted more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."CycleSchedule", "pm"."Cycle" TO app_user;
        GRANT SELECT ON "pm"."WorkItemTransition" TO app_user;
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "pm"."WorkItemTransition" FROM app_user;
        REVOKE ALL ON SEQUENCE "pm"."WorkItemTransition_id_seq" FROM app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CycleSchedule', 'Cycle', 'WorkItemTransition']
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

-- ─── 4) Cycles: ranges and no overlap ─────────────────────────────

ALTER TABLE "pm"."Cycle" ADD CONSTRAINT "Cycle_dates_ordered" CHECK ("endsOn" >= "startsOn");
ALTER TABLE "pm"."Cycle" ADD CONSTRAINT "Cycle_number_positive" CHECK ("number" >= 1);
ALTER TABLE "pm"."CycleSchedule" ADD CONSTRAINT "CycleSchedule_length_range" CHECK ("lengthWeeks" BETWEEN 1 AND 8);
ALTER TABLE "pm"."CycleSchedule" ADD CONSTRAINT "CycleSchedule_upcoming_range" CHECK ("upcomingCount" BETWEEN 1 AND 6);

-- A team's cycles never overlap (dates inclusive at both ends). The usecases
-- check the same rule under the team's cycle lock, so a person sees a 409
-- rather than this constraint's error.
ALTER TABLE "pm"."Cycle" ADD CONSTRAINT "Cycle_no_overlap" EXCLUDE USING gist (
    "tenantId" WITH =,
    "teamId" WITH =,
    daterange("startsOn", "endsOn", '[]') WITH &&
);

-- ─── 5) The transition record, written only by a trigger ──────────
--
-- After every insert, and after an update that changes the item's state,
-- cycle, project or deletion, one row with the item's picture after the
-- change and the category it came from (NULL on the insert row). `at` is the
-- wall clock in UTC (not the transaction start), so two changes in one
-- transaction keep their order; `id` breaks ties. SECURITY DEFINER with a
-- pinned search_path: the function inserts as its owner, so app_user needs
-- (and holds) no INSERT.
CREATE OR REPLACE FUNCTION "pm"."work_item_transition_record"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    from_category "pm"."WorkflowStateCategory" := NULL;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        from_category := OLD."stateCategory";
    END IF;
    INSERT INTO "pm"."WorkItemTransition"
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "deleted", "at")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC');
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

CREATE TRIGGER work_item_transition_insert
    AFTER INSERT ON "pm"."WorkItem"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_transition_record"();

CREATE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "projectId", "deletedAt" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();

-- The record starts here: an item made before has no row until it next
-- changes (Islestone's 2.5a did the same; its analytics read an item's first
-- row as its arrival in the record).

-- Completions and creations, by partial indexes (Prisma cannot declare
-- them; a query spells the predicate exactly).
CREATE INDEX "WorkItemTransition_completions" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at")
    WHERE "stateCategory" = 'DONE' AND "fromStateCategory" IS DISTINCT FROM 'DONE';
CREATE INDEX "WorkItemTransition_creations" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at")
    WHERE "fromStateCategory" IS NULL;
