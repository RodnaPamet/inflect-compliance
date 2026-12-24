-- Islestone module A10a: waiting on (module map; Islestone's sub-phase 2.4b-a,
-- its ADR 0002 §14 and owner decisions 100 and 103 to 107, same licensor), in
-- the `pm` schema.
--
-- 1) Prisma's DDL for WorkItem.waitingOnUserId (the composite FK to the
--    member, RESTRICT as the assignee's, and its index) and
--    WorkItemTransition.waitingOnUserId.
-- 2) The CHECK Prisma cannot declare: a closed item names nobody.
-- 3) The transition record gains the column, in the row and in the columns
--    that fire it, so a later area counts time waiting from recorded changes.
-- Each has a catalogue test (tests/integration/pm-waiting-on.test.ts).

-- ─── 1) Columns, index and FK ─────────────────────────────────────

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "waitingOnUserId" TEXT;

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN     "waitingOnUserId" TEXT;

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_waitingOnUserId_stateCategory_dueDate_idx" ON "pm"."WorkItem"("tenantId", "waitingOnUserId", "stateCategory", "dueDate");

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_tenantId_waitingOnUserId_fkey" FOREIGN KEY ("tenantId", "waitingOnUserId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── 2) A closed item waits on nobody ─────────────────────────────
--
-- Every move into DONE or CANCELLED clears the column through
-- `stateTransitionEffects`; this CHECK makes a path that forgets it fail
-- instead of leaving a stale name.
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_waiting_on_open_only"
    CHECK ("stateCategory" NOT IN ('DONE', 'CANCELLED') OR "waitingOnUserId" IS NULL);

-- ─── 3) The transition record gains waiting on ────────────────────
--
-- The function and the update trigger are replaced with the column in the
-- row and in the columns that fire it; everything else is A7a's
-- (20261219230000_pm_milestones). Rows written before carry NULL.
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
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId", "waitingOnUserId", "deleted", "at")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."waitingOnUserId", NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC');
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

DROP TRIGGER work_item_transition_update ON "pm"."WorkItem";
CREATE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "milestoneId", "waitingOnUserId", "projectId", "deletedAt" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."milestoneId" IS DISTINCT FROM NEW."milestoneId"
        OR OLD."waitingOnUserId" IS DISTINCT FROM NEW."waitingOnUserId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();
