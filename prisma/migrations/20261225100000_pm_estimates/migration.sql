-- Islestone module A19a: estimates (module map; Islestone's sub-phase 3.4a,
-- its ADR 0012 §1 and owner decisions 257 to 259, same licensor), in the `pm`
-- schema.
--
-- 1) Prisma's DDL: the EstimateUnit enum, Team.estimateUnit, the item's two
--    typed estimate columns, and the same two on item templates and on the
--    transition record.
-- 2) The CHECKs Prisma cannot declare: whole points 0 to 100, minutes 0 to
--    60,000 (1,000 hours), on the item and on the item template.
-- 3) The transition record gains both columns, in the row and in the columns
--    that fire it, so the burn-up counts points or hours from recorded
--    changes.
-- 4) The field sets take `estimate` as a configurable built-in field.
--
-- No index: nothing filters or sorts by an estimate. Rows written before
-- carry NULL; nothing is backfilled. Each has a catalogue test
-- (tests/integration/pm-estimates.test.ts).

-- ─── 1) Enum and columns ──────────────────────────────────────────

-- CreateEnum
CREATE TYPE "pm"."EstimateUnit" AS ENUM ('POINTS', 'HOURS');

-- AlterTable
ALTER TABLE "pm"."Team" ADD COLUMN     "estimateUnit" "pm"."EstimateUnit";

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "estimateMinutes" INTEGER,
ADD COLUMN     "estimatePoints" INTEGER;

-- AlterTable
ALTER TABLE "pm"."WorkItemTemplate" ADD COLUMN     "estimateMinutes" INTEGER,
ADD COLUMN     "estimatePoints" INTEGER;

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN     "estimateMinutes" INTEGER,
ADD COLUMN     "estimatePoints" INTEGER;

-- ─── 2) The ranges ────────────────────────────────────────────────
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_estimate_points_range"
    CHECK ("estimatePoints" IS NULL OR "estimatePoints" BETWEEN 0 AND 100);
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_estimate_minutes_range"
    CHECK ("estimateMinutes" IS NULL OR "estimateMinutes" BETWEEN 0 AND 60000);
ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_estimate_points_range"
    CHECK ("estimatePoints" IS NULL OR "estimatePoints" BETWEEN 0 AND 100);
ALTER TABLE "pm"."WorkItemTemplate" ADD CONSTRAINT "WorkItemTemplate_estimate_minutes_range"
    CHECK ("estimateMinutes" IS NULL OR "estimateMinutes" BETWEEN 0 AND 60000);

-- ─── 3) The transition record gains the estimate ──────────────────
--
-- The function and the update trigger are replaced with the two columns in
-- the row and in the columns that fire it; everything else is A10a's
-- (20261222100000_pm_waiting_on).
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
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId",
         "waitingOnUserId", "estimatePoints", "estimateMinutes", "deleted", "at")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."waitingOnUserId", NEW."estimatePoints", NEW."estimateMinutes",
         NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC');
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

DROP TRIGGER work_item_transition_update ON "pm"."WorkItem";
CREATE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "milestoneId", "waitingOnUserId", "projectId", "deletedAt", "estimatePoints", "estimateMinutes" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."milestoneId" IS DISTINCT FROM NEW."milestoneId"
        OR OLD."waitingOnUserId" IS DISTINCT FROM NEW."waitingOnUserId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR OLD."estimatePoints" IS DISTINCT FROM NEW."estimatePoints"
        OR OLD."estimateMinutes" IS DISTINCT FROM NEW."estimateMinutes"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();

-- ─── 4) The field sets take the estimate ──────────────────────────
--
-- A type may require or hide it. Every existing row passes the wider CHECK. A
-- rule on a team that does not estimate is ignored by the evaluation
-- (src/lib/pm/work-items/field-sets.ts), never refused here.
ALTER TABLE "pm"."WorkItemTypeField" DROP CONSTRAINT "WorkItemTypeField_built_in_known";
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_built_in_known"
    CHECK ("builtInField" IS NULL OR "builtInField" IN
        ('description', 'assignee', 'waitingOn', 'priority', 'labels', 'startDate', 'dueDate', 'cycle', 'milestone', 'answer', 'estimate'));
