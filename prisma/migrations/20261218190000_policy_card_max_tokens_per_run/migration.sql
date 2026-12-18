-- The policy card's per-run token ceiling (Inspect Phase 2, owner decision
-- 2026-12-18; docs/implementation-notes/2026-12-18-policy-card-token-ceiling.md).
--
-- A rung of TOKEN_CAP_LADDER (src/lib/agentic/policy-card.ts). The default is
-- the top rung, which IS the engine's own per-run cap (ENGINE_CAPS.MAX_TOKENS),
-- so every existing version takes a value that changes no run.
--
-- ADD COLUMN with a constant default fills existing rows from the catalogue
-- (no table rewrite) and fires no row trigger, so the append-only guard on
-- this table (agent_policy_card_version_immutable, BEFORE UPDATE) is not
-- reached. A running container whose Prisma client predates the column never
-- names it, and its inserts take the default: a rolling deploy is safe.
ALTER TABLE "AgentPolicyCardVersion"
    ADD COLUMN "maxTokensPerRun" INTEGER NOT NULL DEFAULT 200000;

-- The ladder as a backstop for any writer the usecase does not see. Kept in
-- step with TOKEN_CAP_LADDER by tests/unit/policy-card-ladder.test.ts.
ALTER TABLE "AgentPolicyCardVersion"
    ADD CONSTRAINT "AgentPolicyCardVersion_max_tokens_per_run_rung"
    CHECK ("maxTokensPerRun" IN (10000, 20000, 50000, 100000, 200000));
