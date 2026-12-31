-- Islestone module f6 (module map, "As built (f6 …)"): the rows of the transition
-- record in which a due date moved, by project and moment, for the Status page's
-- "what slipped" (`WorkItemTransitionRepository.dueDateMoves`), which writes this
-- predicate word for word.
--
-- Without it the read took every row a project recorded in the period and threw
-- nine in ten away. How many pages that cost was the planner's guess at the order
-- the rows lie in: one page a row (3,005 buffers on the 10,000-item seed) or one
-- page a page (871), from one seed to the next.
--
-- The item's making is left out (`fromStateCategory` is NULL there): the date it
-- came with is not a move. So are the rows from before the dates were kept, whose
-- two sides are both NULL. A write that moves no due date adds nothing here.
--
-- The build reads the table once and holds off item writes for that long. It waits
-- for its lock without a limit: a migration that gives up is recorded as failed, and
-- the application then does not start until somebody repairs it by hand. An older
-- release beside this one goes on as before.
--
-- Prisma cannot declare a partial index; the catalogue test is
-- `tests/integration/pm-date-history.test.ts`.

-- CreateIndex
CREATE INDEX "WorkItemTransition_due_date_moves" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at")
    WHERE "fromStateCategory" IS NOT NULL AND "dueDate" IS DISTINCT FROM "fromDueDate";
