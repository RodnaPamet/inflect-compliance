-- Islestone module 6.3f, in the `pm` schema: a project's monthly token budget
-- for the agents that work on its items here, and the two budgets a session may
-- end over.
--
-- A nullable column without a default, and a CHECK that lets two more values
-- through. Nothing refuses a start with either value before a budget is set,
-- which no release before the next one lets anybody do.

-- ─── 1) The project's budget ──────────────────────────────────────
-- NULL is no budget of its own, 0 is no runs.
ALTER TABLE "pm"."Project" ADD COLUMN "agentMonthlyTokenBudget" INTEGER;
ALTER TABLE "pm"."Project" ADD CONSTRAINT "Project_agentMonthlyTokenBudget_nonneg"
    CHECK ("agentMonthlyTokenBudget" IS NULL OR "agentMonthlyTokenBudget" >= 0) NOT VALID;
ALTER TABLE "pm"."Project" VALIDATE CONSTRAINT "Project_agentMonthlyTokenBudget_nonneg";

-- ─── 2) Why a run did not start ───────────────────────────────────
-- `MODULE_RUN_REFUSALS`, as in `20270220110000_pm_delegate_runs`, with the
-- agent's budget and the project's (to the Platform, the group's).
ALTER TABLE "pm"."DelegateSession" DROP CONSTRAINT "DelegateSession_start_refusal";
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_start_refusal"
    CHECK (("startRefusal" IS NULL OR "startRefusal" IN ('NOT_ALLOWED', 'NOT_RUNNABLE', 'TEXT_REFUSED', 'BUDGET', 'AGENT_BUDGET', 'GROUP_BUDGET', 'BUSY', 'OTHER'))
       AND ("startRefusal" IS NOT NULL AND "startRefusal" <> 'BUSY') = ("endReason" IS NOT NULL AND "endReason" = 'NOT_STARTED')) NOT VALID;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_start_refusal";
