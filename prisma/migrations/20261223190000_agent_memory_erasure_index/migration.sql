-- Agent memory: an index the DSAR erasure can seek on.
--
-- The erasure deletes every memory linked to one person, in every tenant
-- (AgentMemoryRepository.deleteNamingPerson), so its WHERE names
-- "subjectUserId" alone. The index made for it led with "tenantId", which no
-- query on that column names, so the delete scanned the table. This replaces it
-- with one leading on "subjectUserId".
--
-- Not CONCURRENTLY: a migration runs in a transaction. The table holds at most
-- a few hundred rows per agent, so the build and its write lock are brief. No
-- code names either index, so a container on the old build is unaffected.
--
-- Rollback: DROP INDEX "AgentMemory_subjectUserId_idx", then
--   CREATE INDEX "AgentMemory_tenantId_subjectUserId_idx" ON "AgentMemory"("tenantId", "subjectUserId");

DROP INDEX IF EXISTS "AgentMemory_tenantId_subjectUserId_idx";

CREATE INDEX "AgentMemory_subjectUserId_idx" ON "AgentMemory"("subjectUserId");
