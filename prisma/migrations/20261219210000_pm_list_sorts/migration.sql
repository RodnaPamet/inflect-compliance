-- The PM module's list sorts (Islestone module A5b; Islestone's migration
-- 20261120120000_saved_views_and_custom_fields, its part 5, same licensor).
--
-- The table is the module's own and came with an earlier release (A1). Only the
-- workspaces the module's preview names can hold rows in it, so the indexes are
-- built inline rather than CONCURRENTLY: that one table is locked while the
-- migration runs.

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "priorityRank" INTEGER NOT NULL DEFAULT 5;

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_projectId_createdAt_id_idx" ON "pm"."WorkItem"("tenantId", "projectId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_projectId_dueDate_id_idx" ON "pm"."WorkItem"("tenantId", "projectId", "dueDate", "id");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_projectId_priorityRank_id_idx" ON "pm"."WorkItem"("tenantId", "projectId", "priorityRank", "id");

-- ─── WorkItem.priorityRank, written only by a trigger ──────────────────
--
-- Postgres orders an enum by declaration, so `WorkItemPriority` sorts NONE
-- first; the "urgent first" list sort reads this rank. The trigger is its
-- only writer: it fires on every insert and on any update of either column,
-- so no write can leave the rank stale or set it by hand.
CREATE OR REPLACE FUNCTION "pm"."work_item_priority_rank"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW."priorityRank" := CASE NEW."priority"
        WHEN 'URGENT' THEN 1
        WHEN 'HIGH' THEN 2
        WHEN 'MEDIUM' THEN 3
        WHEN 'LOW' THEN 4
        ELSE 5
    END;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_priority_rank
    BEFORE INSERT OR UPDATE OF "priority", "priorityRank" ON "pm"."WorkItem"
    FOR EACH ROW EXECUTE FUNCTION "pm"."work_item_priority_rank"();

-- Rows written before the trigger.
UPDATE "pm"."WorkItem" SET "priorityRank" = CASE "priority"
    WHEN 'URGENT' THEN 1
    WHEN 'HIGH' THEN 2
    WHEN 'MEDIUM' THEN 3
    WHEN 'LOW' THEN 4
    ELSE 5
END;
