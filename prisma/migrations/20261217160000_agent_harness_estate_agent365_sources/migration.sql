-- The harness report contract `inflect-agent-harness/6` (scanent 0.29.0, #6339)
-- adds two source kinds: `agent365`, the agents a Microsoft 365 tenant's
-- Agent 365 catalogue lists (Copilot packages), and `entra-agent-id`, the Entra
-- agent identities a directory holds. An estate declares the sources its
-- scanner reads, and `AgentHarnessEstateSource_kind_known` pins that list to
-- the contract's (`SOURCE_KINDS` in src/lib/agentic/harness-contract-rules.ts),
-- so the pin follows the contract: the same nine kinds, and the two new ones.
--
-- WIDENING ONLY. Every row the old CHECK admitted, the new one admits, so no
-- row is touched and a container still running the previous release, whose
-- schema validation refuses both kinds before they reach the database, is
-- unaffected during a rolling deploy. Re-runnable: the DROP is IF EXISTS, and
-- both statements run in the migration's one transaction.
--
-- `tests/unit/agentic/harness-contract.test.ts` reads the newest migration that
-- names this constraint and fails unless its list is `SOURCE_KINDS`.

ALTER TABLE "AgentHarnessEstateSource"
    DROP CONSTRAINT IF EXISTS "AgentHarnessEstateSource_kind_known";

ALTER TABLE "AgentHarnessEstateSource"
    ADD CONSTRAINT "AgentHarnessEstateSource_kind_known"
    CHECK ("kind" IN ('entra-sp', 'okta-app', 'vault', 'mcp', 'runtime', 'cicd', 'inflect-register', 'code', 'gcp-sa', 'agent365', 'entra-agent-id'));
