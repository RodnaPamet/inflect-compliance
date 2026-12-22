-- A purged project somebody recorded time in leaves a tombstone (Islestone
-- modules A19 and A20; Islestone's `20261222120600_project_tombstone` and
-- `20261224120000_project_tombstone_team`, same licensor; its owner decisions
-- 281 and 305). Until now the module's purge kept such a project whole, items
-- and all (A19c).
--
-- Time entries are kept for the workspace's life, each with the project it was
-- recorded in (`TimeEntry.projectId` is NOT NULL). The purge now removes such a
-- project's items and everything it holds, and keeps the project's row: its id,
-- workspace, name, key prefix, version, and when it was made, archived and
-- deleted and by whom, marked `purgedAt`. So timesheets, totals and the export
-- stay right, and the key prefix is never used again.
--
-- 1) `Project.purgedAt`, set only on a tombstone. A tombstone is deleted (every
--    live read already leaves it out), names no due date and no initiative, and
--    can never be restored: the CHECK keeps `deletedAt` set beside it.
-- 2) `Project.teamId` is NULL only on a tombstone (CHECK), so a team that only
--    tombstones named can be deleted. Only `WorkItem` references
--    `Project(id, teamId, tenantId)`, and a tombstone has no item left.
-- 3) The time entries' link to their project becomes DEFERRABLE INITIALLY
--    IMMEDIATE: unchanged for every other write. The purge defers it in its own
--    transaction, deletes the project's row (so every child goes by the
--    cascades the database declares, a table added later included) and inserts
--    the row again under the same id before the commit, when the deferred check
--    finds it.
--
-- The purge of a whole deleted workspace is unchanged: it deletes the time
-- entries before the projects, and a tombstone is a project like any other.
--
-- Rollback: the previous image never writes `purgedAt`, keeps a deleted project
-- with time as before, and reads a tombstone only in Time totals and the
-- export. Its client takes the column for one that always holds a value, but
-- passes a NULL on as it is (tried on Prisma 7), and nothing there uses it. A
-- restore of a tombstone by its id is refused by the first CHECK below.
-- Undoing the schema needs a team on every tombstone first:
--   UPDATE "pm"."Project" p SET "teamId" = (SELECT t."id" FROM "pm"."Team" t WHERE t."tenantId" = p."tenantId" ORDER BY t."id" LIMIT 1) WHERE "teamId" IS NULL;
--   ALTER TABLE "pm"."Project" DROP CONSTRAINT "Project_team_unless_tombstone", DROP CONSTRAINT "Project_purged_is_tombstone",
--     ALTER COLUMN "teamId" SET NOT NULL, DROP COLUMN "purgedAt";
--   ALTER TABLE "pm"."TimeEntry" ALTER CONSTRAINT "TimeEntry_projectId_tenantId_fkey" NOT DEFERRABLE;

-- ─── 1) The tombstone's mark ──────────────────────────────────────
ALTER TABLE "pm"."Project" ADD COLUMN "purgedAt" TIMESTAMP(3);

ALTER TABLE "pm"."Project" ADD CONSTRAINT "Project_purged_is_tombstone"
    CHECK ("purgedAt" IS NULL OR ("deletedAt" IS NOT NULL AND "dueDate" IS NULL AND "initiativeId" IS NULL));

-- ─── 2) Its team is dropped ───────────────────────────────────────
ALTER TABLE "pm"."Project" ALTER COLUMN "teamId" DROP NOT NULL;

ALTER TABLE "pm"."Project" ADD CONSTRAINT "Project_team_unless_tombstone"
    CHECK ("teamId" IS NOT NULL OR "purgedAt" IS NOT NULL);

-- ─── 3) The deferrable link ───────────────────────────────────────
ALTER TABLE "pm"."TimeEntry" ALTER CONSTRAINT "TimeEntry_projectId_tenantId_fkey" DEFERRABLE INITIALLY IMMEDIATE;
