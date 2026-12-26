-- Islestone module 8.4d: people make a project private. One new column on `Project`,
-- nullable and with no default, so no row is rewritten, and one partial index that is
-- empty until somebody loses sight of a project.
--
-- `accessCleanupAskedAt` is written in the transaction that takes sight away and is
-- cleared by the job `pm-access-cleanup` once nobody who cannot see the project is named
-- in it. The job is queued too; the column is what a queue that failed, or a worker that
-- stopped half way, cannot lose.
--
-- Both wait for a short lock on "Project" without a limit: a migration that gives up is
-- recorded as failed, and the application then does not start until somebody repairs it.
-- The release before this one reads and writes neither.

-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN "accessCleanupAskedAt" TIMESTAMP(3);

-- The sweep asks for these alone, each quarter of an hour, in every workspace.
-- `ProjectAccessRepository.cleanupsAsked` writes the condition as it stands here.
CREATE INDEX "Project_access_cleanup" ON "pm"."Project"("tenantId", "id") WHERE "accessCleanupAskedAt" IS NOT NULL;
