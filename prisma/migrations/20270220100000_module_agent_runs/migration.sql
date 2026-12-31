-- Islestone module 6.3c1 (U25): a module asks the engine for an agent's run
-- about one of its records, and hears how the run ended.
--
--   1. A profile version may allow the DELEGATION trigger. The CHECK is widened
--      in the deploy that teaches every reader the value; no writer stores it
--      until the release after (decisions 812 and 842).
--   2. ModuleAgentRun: one row per request, with the module's own id. It holds
--      ids, times and closed codes, and no text of any kind: what the agent was
--      asked is sealed in the run's own context, and what it answered is read
--      from the run when the result is handed over.
--   3. Two triggers mark a request ended and due, whoever ended its run (the
--      worker, the reaper, an operator's stop), so no writer of a run's status
--      can miss one. The job `module-agent-run-results` hands the results over.
--
-- Additive: a wider CHECK, a new table, two trigger functions and two triggers.
-- A build before this one reads and writes none of it.

-- ─── 1) The trigger's CHECK ───────────────────────────────────────
-- Dropping and re-adding a CHECK on a populated table: every stored row
-- already satisfies the narrower list, so the new constraint validates.
ALTER TABLE "AgentProfileVersion" DROP CONSTRAINT "AgentProfileVersion_triggers_allowed";
ALTER TABLE "AgentProfileVersion" ADD CONSTRAINT "AgentProfileVersion_triggers_allowed"
    CHECK (
        "allowedTriggers" IS NOT NULL
        AND cardinality("allowedTriggers") >= 1
        AND "allowedTriggers" <@ ARRAY['ASK', 'AUTOMATION', 'TEST_RUN', 'MESSAGE', 'DELEGATION']::text[]
    );

-- ─── 2) The table ─────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "ModuleAgentRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "asUserId" TEXT NOT NULL,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "runEndedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedAs" TEXT,

    CONSTRAINT "ModuleAgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModuleAgentRun_agentId_tenantId_idx" ON "ModuleAgentRun"("agentId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ModuleAgentRun_tenantId_id_key" ON "ModuleAgentRun"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ModuleAgentRun_runId_tenantId_key" ON "ModuleAgentRun"("runId", "tenantId");

-- AddForeignKey
ALTER TABLE "ModuleAgentRun" ADD CONSTRAINT "ModuleAgentRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModuleAgentRun" ADD CONSTRAINT "ModuleAgentRun_agentId_tenantId_fkey" FOREIGN KEY ("agentId", "tenantId") REFERENCES "RegisteredAgent"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModuleAgentRun" ADD CONSTRAINT "ModuleAgentRun_runId_tenantId_fkey" FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- One open request per record. Open until its run ENDED, not until the module
-- heard of it: the module may start the next run while it is being told.
CREATE UNIQUE INDEX "ModuleAgentRun_open_subject" ON "ModuleAgentRun"("tenantId", "module", "subjectId")
    WHERE "runEndedAt" IS NULL;
-- What the job reads each minute, across workspaces, and what it deletes by age.
CREATE INDEX "ModuleAgentRun_due" ON "ModuleAgentRun"("nextAttemptAt")
    WHERE "closedAt" IS NULL;
CREATE INDEX "ModuleAgentRun_closed" ON "ModuleAgentRun"("closedAt")
    WHERE "closedAt" IS NOT NULL;

-- ─── 3) CHECKs ────────────────────────────────────────────────────
-- Closed once, with a code, and only after it ended; delivered says exactly
-- that the module's handler returned; and a request that waits for a run has a
-- moment it is given up at.
ALTER TABLE "ModuleAgentRun" ADD CONSTRAINT "ModuleAgentRun_closed_shape"
    CHECK (
        ("closedAt" IS NULL) = ("closedAs" IS NULL)
        AND ("closedAs" IS NULL OR "closedAs" IN ('DELIVERED', 'STOPPED', 'MODULE_GONE', 'GAVE_UP'))
        AND ("closedAt" IS NULL OR ("runEndedAt" IS NOT NULL AND "nextAttemptAt" IS NULL))
        AND ("deliveredAt" IS NOT NULL) = ("closedAs" IS NOT NULL AND "closedAs" = 'DELIVERED')
    );
ALTER TABLE "ModuleAgentRun" ADD CONSTRAINT "ModuleAgentRun_waits_with_an_end"
    CHECK (
        "attempts" >= 0
        AND ("runId" IS NOT NULL OR "closedAt" IS NOT NULL OR "nextAttemptAt" IS NOT NULL)
        AND ("runEndedAt" IS NULL OR "closedAt" IS NOT NULL OR "nextAttemptAt" IS NOT NULL)
    );

-- ─── 4) The triggers ──────────────────────────────────────────────
-- SECURITY DEFINER, so the reads see their rows whatever context the writer
-- holds: a run's status is written by the worker, the reaper and an operator's
-- Abort, and a writer without `app.tenant_id` would otherwise see no request
-- and the result would be lost silently (the lesson of #5187, as for
-- `agent365_message_reply_on_run_settled`). Each reads only the row's own
-- workspace and writes only into it.

-- A run that settled, and that a module asked for: ended, and due now.
CREATE OR REPLACE FUNCTION module_agent_run_on_run_settled() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE "ModuleAgentRun" m
       SET "runEndedAt" = CURRENT_TIMESTAMP, "nextAttemptAt" = CURRENT_TIMESTAMP
     WHERE m."runId" = NEW."id" AND m."tenantId" = NEW."tenantId" AND m."runEndedAt" IS NULL;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS workflow_run_module_agent_run ON "WorkflowRun";
CREATE TRIGGER workflow_run_module_agent_run
    AFTER UPDATE OF "status" ON "WorkflowRun"
    FOR EACH ROW
    WHEN (
        OLD."status" IS DISTINCT FROM NEW."status"
        AND NEW."agentId" IS NOT NULL
        AND NEW."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    )
    EXECUTE FUNCTION module_agent_run_on_run_settled();

-- A request given a run that has ALREADY settled: the run's trigger fired
-- before the request named it, so it is marked now. The run's row is locked
-- FOR SHARE first: a settlement under way commits before this reads the status,
-- and one that begins after waits for this row and then finds it.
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
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS module_agent_run_named ON "ModuleAgentRun";
CREATE TRIGGER module_agent_run_named
    BEFORE UPDATE OF "runId" ON "ModuleAgentRun"
    FOR EACH ROW
    WHEN (OLD."runId" IS NULL AND NEW."runId" IS NOT NULL)
    EXECUTE FUNCTION module_agent_run_on_run_named();

DO $$
BEGIN
    IF (SELECT count(*) FROM pg_proc
         WHERE proname IN ('module_agent_run_on_run_settled', 'module_agent_run_on_run_named')
           AND pronamespace = 'public'::regnamespace
           AND prosecdef) <> 2 THEN
        RAISE EXCEPTION '6.3c1: the module run triggers must be SECURITY DEFINER';
    END IF;
END $$;

-- ─── 5) Row-level security ────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "ModuleAgentRun" TO app_user;

ALTER TABLE "ModuleAgentRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ModuleAgentRun" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "ModuleAgentRun";
CREATE POLICY tenant_isolation ON "ModuleAgentRun"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ModuleAgentRun";
CREATE POLICY tenant_isolation_insert ON "ModuleAgentRun"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ModuleAgentRun";
CREATE POLICY superuser_bypass ON "ModuleAgentRun"
    USING (current_setting('role') != 'app_user');
