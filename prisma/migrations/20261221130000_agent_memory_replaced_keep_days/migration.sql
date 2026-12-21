-- Agent memory, Step 8: how long a workspace keeps a memory that a newer one
-- replaced, before the daily sweep deletes it (owner decision D-MEM-10,
-- 2026-12-21; docs/agent-memory-design.md).
--
-- Recall stops returning a replaced memory the moment it is replaced, so the
-- only thing keeping it longer buys is a recent history for the memory page.
-- 0, the default, keeps nothing: the next daily sweep deletes it. An OWNER sets
-- it on Admin -> AI features -> Memory, through
-- src/app-layer/usecases/agent-oversight-settings.ts and nothing else.

ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN "agentMemoryReplacedKeepDays" INTEGER NOT NULL DEFAULT 0;

-- The vocabulary of src/lib/agentic/memory/replaced-keep-days.ts; a unit test
-- reads both sides.
ALTER TABLE "TenantSecuritySettings" ADD CONSTRAINT "TenantSecuritySettings_agent_memory_replaced_keep_days"
    CHECK ("agentMemoryReplacedKeepDays" IN (0, 7, 30, 90));
