-- Islestone module A7a: the PM module's milestones (module map; Islestone's
-- sub-phase 2.5b, same licensor), in the `pm` schema.
--
-- 1) Prisma's DDL for Milestone, WorkItem.milestoneId with its composite FK
--    and index, and WorkItemTransition.milestoneId, with the edit Prisma
--    cannot express: "sortKey" is COLLATE "C" (byte order, as every sort key).
-- 2) The grants, 3) row-level security with the module-visibility policy,
-- 4) the transition record records the milestone too. Each construct has a
--    catalogue test (tests/integration/pm-milestones.test.ts).
--
-- The item's FK to its milestone is NO ACTION, not RESTRICT: deleting a
-- workspace (or a project with items left) removes its items and milestones
-- in one cascading statement, and NO ACTION checks the reference at its end.
-- A delete of a milestone an item still names is refused all the same; the
-- usecase clears the items first.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "milestoneId" TEXT;

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN     "milestoneId" TEXT;

-- CreateTable
CREATE TABLE "pm"."Milestone" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dueDate" DATE,
    "sortKey" TEXT COLLATE "C" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Milestone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Milestone_tenantId_projectId_sortKey_idx" ON "pm"."Milestone"("tenantId", "projectId", "sortKey");

-- CreateIndex
CREATE UNIQUE INDEX "Milestone_id_tenantId_key" ON "pm"."Milestone"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Milestone_id_projectId_tenantId_key" ON "pm"."Milestone"("id", "projectId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Milestone_tenantId_projectId_name_key" ON "pm"."Milestone"("tenantId", "projectId", "name");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_milestoneId_stateCategory_idx" ON "pm"."WorkItem"("tenantId", "milestoneId", "stateCategory");

-- AddForeignKey
ALTER TABLE "pm"."Milestone" ADD CONSTRAINT "Milestone_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Milestone" ADD CONSTRAINT "Milestone_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_milestoneId_projectId_tenantId_fkey" FOREIGN KEY ("milestoneId", "projectId", "tenantId") REFERENCES "pm"."Milestone"("id", "projectId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Milestone" TO app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Milestone']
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

-- ─── 4) The transition record gains the milestone ─────────────────
--
-- The function and the update trigger are replaced with the milestone in the
-- row and in the columns that fire it; everything else is A6a's
-- (20261219220000_pm_cycles_and_transitions). Rows written before carry NULL.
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
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId", "deleted", "at")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC');
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

DROP TRIGGER work_item_transition_update ON "pm"."WorkItem";
CREATE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "milestoneId", "projectId", "deletedAt" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."milestoneId" IS DISTINCT FROM NEW."milestoneId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();
