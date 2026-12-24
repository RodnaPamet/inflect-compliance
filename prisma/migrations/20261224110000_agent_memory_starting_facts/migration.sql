-- Agent memory: facts a person gives an agent (starting facts, D-MEM-12).
--
-- Until now every row came from the agent's own run. A person holding
-- agent_memory.manage may now add facts, so a row says who did.
--
-- A plain id with no foreign key, as sourceRunId and subjectUserId are: the
-- fact outlives the account of the person who added it.
--
-- The CHECK keeps the two origins apart. A person's row names the person, is
-- TENANT_AUTHORED and names no run; every other row names no person. It holds
-- for every row there is: no writer has ever set provenance, so all are
-- THIRD_PARTY_INGESTED. The append-only trigger compares whole rows, so the new
-- column is frozen at insert with the rest.
--
-- A container on the old build never names the column and writes rows the CHECK
-- admits, so the two builds can run side by side.
--
-- Rollback: revert the application. The nullable column can stay. To remove it:
--   DELETE FROM "AgentMemory" WHERE "addedByUserId" IS NOT NULL;
--   ALTER TABLE "AgentMemory" DROP CONSTRAINT "AgentMemory_added_by_a_person";
--   ALTER TABLE "AgentMemory" DROP COLUMN "addedByUserId";

ALTER TABLE "AgentMemory" ADD COLUMN "addedByUserId" TEXT;

ALTER TABLE "AgentMemory" ADD CONSTRAINT "AgentMemory_added_by_a_person" CHECK (
    ("addedByUserId" IS NOT NULL) = ("provenance" = 'TENANT_AUTHORED'::"AgentContentProvenance")
    AND ("addedByUserId" IS NULL OR "sourceRunId" IS NULL)
    AND ("addedByUserId" IS NULL OR length("addedByUserId") BETWEEN 1 AND 128)
);
