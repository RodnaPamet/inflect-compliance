-- Monthly token budgets beside the workspace's own (Islestone module 6.3f): one
-- per registered agent, and one per group of a module's records.
--
--   1. RegisteredAgent.monthlyTokenBudget: NULL is no budget, 0 is no runs, as
--      for the workspace's (`20260921090000_agent_monthly_token_budget`).
--   2. WorkflowRun.tokenCap: the most tokens a run may use, fixed when it
--      starts. A live run is counted at it, so the run's own row is the
--      reservation: no counter to keep, and nothing to give back when it ends.
--      NULL on every run there is, and on one an older release starts while
--      both are up; it reads as the engine's ceiling, which is never less.
--   3. ModuleAgentRun.groupId: the group a module's run is charged to. An id
--      that means nothing here, and no FK for that reason.
--   4. The indexes the two sums read. A sum runs only for a budget that is set,
--      over one agent's or one group's runs of one month.
--
-- Additive: three nullable columns without a default, so no table is
-- rewritten. No budget can be set before the next release, when every
-- container counts runs this way.

-- ─── 1) Columns ───────────────────────────────────────────────────
ALTER TABLE "RegisteredAgent" ADD COLUMN "monthlyTokenBudget" INTEGER;
ALTER TABLE "WorkflowRun" ADD COLUMN "tokenCap" INTEGER;
ALTER TABLE "ModuleAgentRun" ADD COLUMN "groupId" TEXT;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
-- Each holds for every existing row (all NULL); NOT VALID and VALIDATE keep the
-- scan from holding writers off.
ALTER TABLE "RegisteredAgent" ADD CONSTRAINT "RegisteredAgent_monthlyTokenBudget_nonneg"
    CHECK ("monthlyTokenBudget" IS NULL OR "monthlyTokenBudget" >= 0) NOT VALID;
ALTER TABLE "RegisteredAgent" VALIDATE CONSTRAINT "RegisteredAgent_monthlyTokenBudget_nonneg";
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_tokenCap_nonneg"
    CHECK ("tokenCap" IS NULL OR "tokenCap" >= 0) NOT VALID;
ALTER TABLE "WorkflowRun" VALIDATE CONSTRAINT "WorkflowRun_tokenCap_nonneg";

-- ─── 3) Indexes ───────────────────────────────────────────────────
-- The agent's runs by month. It answers everything the narrower one did, the
-- foreign key included, so that one goes.
CREATE INDEX "WorkflowRun_tenantId_agentId_startedAt_idx" ON "WorkflowRun"("tenantId", "agentId", "startedAt");
DROP INDEX "WorkflowRun_tenantId_agentId_idx";
-- A group's requests by month, and a record's requests. Neither names `module`:
-- under row-level security a comparison of an enum is a filter and never an
-- index condition, so in second place it would hide the columns after it.
CREATE INDEX "ModuleAgentRun_tenantId_groupId_createdAt_idx" ON "ModuleAgentRun"("tenantId", "groupId", "createdAt");
CREATE INDEX "ModuleAgentRun_tenantId_subjectId_idx" ON "ModuleAgentRun"("tenantId", "subjectId");
