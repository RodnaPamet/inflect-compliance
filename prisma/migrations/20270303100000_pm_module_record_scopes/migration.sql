-- Islestone module 8.4c: which group of a module's records (in PM, which project) a
-- proposal of an agent is about, and which one a run was started about. The queue
-- and the pages of runs ask the module which groups a reader may not see, and leave
-- those rows out. The columns hold ids that mean nothing to the Platform, and no text.
--
-- 1) AgentProposal: the record and its group, NULL on every row there is. Such a row of
--    a module is shown, once a project of the workspace is private, only to those who
--    see every project, so nothing is filled in.
-- 2) WorkflowRun: the module and the group, copied from the module's request by the
--    trigger that already runs when a request is given its run. A run started by the
--    build before this one gets them too.
-- 3) The runs whose requests are still there (they are deleted after 90 days).
--
-- Nothing can be private in this release (8.4d lets people say so, a release later),
-- so no reader's answer changes with it.

-- Each table is locked for a moment, and the locks are waited for without a limit: a
-- migration that gives up is recorded as failed, and the application then does not
-- start until somebody repairs it by hand.

-- ─── 1) The proposals ─────────────────────────────────────────────
-- AlterTable
ALTER TABLE "AgentProposal" ADD COLUMN "moduleRecordId" TEXT,
ADD COLUMN "moduleScopeId" TEXT;

-- CreateIndex
CREATE INDEX "AgentProposal_tenantId_moduleRecordId_idx" ON "AgentProposal"("tenantId", "moduleRecordId");

ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_module_scope_shape"
    CHECK ("sourceModule" IS NOT NULL OR ("moduleRecordId" IS NULL AND "moduleScopeId" IS NULL));

-- ─── 2) The runs ──────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN "sourceModule" "GrantedModule",
ADD COLUMN "moduleScopeId" TEXT;

ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_module_scope_shape"
    CHECK ("sourceModule" IS NOT NULL OR "moduleScopeId" IS NULL);

-- Whether a workspace keeps a run of a module at all: what the queue asks in one that holds no
-- module (`keepsModuleRun`). Prisma cannot declare a partial index; the catalogue test
-- is in `tests/integration/module-record-visibility.test.ts`.
-- CreateIndex
CREATE INDEX "WorkflowRun_of_a_module" ON "WorkflowRun"("tenantId") WHERE "sourceModule" IS NOT NULL;

-- As migration 20270220100000 made it, and at its end the run says what it is about.
-- Still SECURITY DEFINER, for the reason given there; it writes only the row's own
-- workspace. The run was created in this very transaction, so nobody waits for it.
CREATE OR REPLACE FUNCTION module_agent_run_on_run_named() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    run_status text;
BEGIN
    SELECT r."status"::text INTO run_status
      FROM "WorkflowRun" r
     WHERE r."id" = NEW."runId" AND r."tenantId" = NEW."tenantId"
       FOR SHARE;
    IF run_status IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE') AND NEW."runEndedAt" IS NULL THEN
        NEW."runEndedAt" := CURRENT_TIMESTAMP;
        NEW."nextAttemptAt" := CURRENT_TIMESTAMP;
    END IF;
    UPDATE "WorkflowRun" r
       SET "sourceModule" = NEW."module", "moduleScopeId" = NEW."groupId"
     WHERE r."id" = NEW."runId" AND r."tenantId" = NEW."tenantId";
    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF NOT (SELECT prosecdef FROM pg_proc
             WHERE proname = 'module_agent_run_on_run_named' AND pronamespace = 'public'::regnamespace) THEN
        RAISE EXCEPTION '8.4c: the trigger that names a module''s run must be SECURITY DEFINER';
    END IF;
END $$;

-- ─── 3) The runs there are ────────────────────────────────────────
UPDATE "WorkflowRun" r
   SET "sourceModule" = m."module", "moduleScopeId" = m."groupId"
  FROM "ModuleAgentRun" m
 WHERE m."runId" = r."id" AND m."tenantId" = r."tenantId";
