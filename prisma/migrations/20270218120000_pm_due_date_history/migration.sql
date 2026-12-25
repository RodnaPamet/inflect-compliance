-- Islestone module 7.0: a work item's dates are kept as they change (module
-- map, "As built (7.0 …)"), in the `pm` schema.
--
-- 1) The columns.
-- 2) The transition record's trigger also fires on the start and the due date,
--    and writes the dates after and before the change into every row.
--
-- Nothing is backfilled: each row carries the dates from BEFORE its change, so
-- the first change of an item that was there already says what it moved from.
-- No row is written or rewritten: the defaults are constants.
--
-- One explicit transaction, its locks taken in the order an item's write takes
-- them ("WorkItem", then "WorkItemTransition" through the trigger), so it waits
-- for a write under way and cannot deadlock with one; reads of items go on.
-- The BEGIN is needed: Prisma 7 sends a file it can parse statement by
-- statement, each in a transaction of its own.
--
-- An older release beside this one: its writes go through the same trigger, so
-- its date changes are recorded; its reads of the record do not know
-- "datesOnly". Each construct has a catalogue test
-- (tests/integration/pm-date-history.test.ts).

BEGIN;

LOCK TABLE "pm"."WorkItem" IN SHARE ROW EXCLUSIVE MODE;

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
--
-- The table's grants and policies cover them: `app_user` still holds SELECT
-- alone. No index: nothing reads the dates yet.

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN     "datesOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "datesRecorded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dueDate" DATE,
ADD COLUMN     "fromDueDate" DATE,
ADD COLUMN     "fromStartDate" DATE,
ADD COLUMN     "startDate" DATE;

-- ─── 2) The transition record gains the dates ─────────────────────
--
-- The function of A39a (20270126110000_pm_imports) with six columns added, and
-- the trigger of A19a (20261225100000_pm_estimates) with two. A column that
-- joins the trigger later joins `dates_only`'s list too, or a change of it
-- beside a date would be left out of every figure (the test reads the
-- trigger's columns from the catalogue and tries each).
CREATE OR REPLACE FUNCTION "pm"."work_item_transition_record"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    from_category "pm"."WorkflowStateCategory" := NULL;
    import_id text := NULL;
    from_start date := NULL;
    from_due date := NULL;
    dates_only boolean := false;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        from_category := OLD."stateCategory";
        from_start := OLD."startDate";
        from_due := OLD."dueDate";
        dates_only :=
            (OLD."startDate" IS DISTINCT FROM NEW."startDate" OR OLD."dueDate" IS DISTINCT FROM NEW."dueDate")
            AND OLD."stateId" IS NOT DISTINCT FROM NEW."stateId"
            AND OLD."cycleId" IS NOT DISTINCT FROM NEW."cycleId"
            AND OLD."milestoneId" IS NOT DISTINCT FROM NEW."milestoneId"
            AND OLD."waitingOnUserId" IS NOT DISTINCT FROM NEW."waitingOnUserId"
            AND OLD."projectId" IS NOT DISTINCT FROM NEW."projectId"
            AND OLD."estimatePoints" IS NOT DISTINCT FROM NEW."estimatePoints"
            AND OLD."estimateMinutes" IS NOT DISTINCT FROM NEW."estimateMinutes"
            AND (OLD."deletedAt" IS NULL) = (NEW."deletedAt" IS NULL);
    ELSE
        import_id := NULLIF(current_setting('app.import_id', true), '');
    END IF;
    INSERT INTO "pm"."WorkItemTransition"
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId",
         "waitingOnUserId", "estimatePoints", "estimateMinutes", "startDate", "fromStartDate", "dueDate", "fromDueDate",
         "datesRecorded", "datesOnly", "deleted", "at", "importId")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."waitingOnUserId", NEW."estimatePoints", NEW."estimateMinutes",
         NEW."startDate", from_start, NEW."dueDate", from_due,
         true, dates_only, NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC', import_id);
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

-- OR REPLACE, not DROP and CREATE: it holds off writes for a moment and no read.
CREATE OR REPLACE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "milestoneId", "waitingOnUserId", "projectId", "deletedAt", "estimatePoints", "estimateMinutes",
        "startDate", "dueDate" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."milestoneId" IS DISTINCT FROM NEW."milestoneId"
        OR OLD."waitingOnUserId" IS DISTINCT FROM NEW."waitingOnUserId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR OLD."estimatePoints" IS DISTINCT FROM NEW."estimatePoints"
        OR OLD."estimateMinutes" IS DISTINCT FROM NEW."estimateMinutes"
        OR OLD."startDate" IS DISTINCT FROM NEW."startDate"
        OR OLD."dueDate" IS DISTINCT FROM NEW."dueDate"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();

COMMIT;
