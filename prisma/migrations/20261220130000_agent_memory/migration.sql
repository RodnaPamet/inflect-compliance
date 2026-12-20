-- Agent memory, Step 1: the store (docs/agent-memory-design.md).
--
-- One table, "AgentMemory": what one registered agent remembers between runs.
-- Reached by nothing in production yet: no route, tool, page or job reads or
-- writes it until later steps, and those ship behind the policy card's memory
-- mode, which no card holds yet.
--
--   * Tenant-scoped under RLS + FORCE (the triple and the insert policy).
--   * Per agent: every read and write names agentId (a WHERE, not a policy).
--   * Append-only: a BEFORE UPDATE trigger admits only the one-time
--     supersededAt stamp and the key-rotation re-wrap of the two encrypted
--     columns. A person may DELETE a row outright.
--   * One live row per (tenant, agent, textDigest): a partial unique index,
--     which Prisma cannot declare.
--
-- READERS BEFORE WRITERS. A new table read by nothing an older client selects;
-- no enum value is added.

CREATE TABLE "AgentMemory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "policyCardVersion" INTEGER NOT NULL,
    "profileVersion" INTEGER,
    "sourceRunId" TEXT,
    "memoryText" TEXT NOT NULL,
    "memoryEmbedding" TEXT NOT NULL,
    "embeddingRevision" TEXT NOT NULL,
    "embeddingDims" INTEGER NOT NULL,
    "textDigest" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "provenance" "AgentContentProvenance" NOT NULL DEFAULT 'THIRD_PARTY_INGESTED',
    "guardVerdict" TEXT NOT NULL,
    "guardRuleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subjectUserId" TEXT,
    "supersedesId" TEXT,
    "supersededAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentMemory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentMemory_tenantId_agentId_supersededAt_expiresAt_idx"
    ON "AgentMemory"("tenantId", "agentId", "supersededAt", "expiresAt");
CREATE INDEX "AgentMemory_tenantId_sourceRunId_idx" ON "AgentMemory"("tenantId", "sourceRunId");
CREATE INDEX "AgentMemory_tenantId_subjectUserId_idx" ON "AgentMemory"("tenantId", "subjectUserId");

-- One LIVE memory per agent and fact. A superseded row leaves the index, so the
-- same fact may be learned again after it was replaced.
CREATE UNIQUE INDEX "AgentMemory_one_live_per_agent_digest"
    ON "AgentMemory"("tenantId", "agentId", "textDigest")
    WHERE "supersededAt" IS NULL;

ALTER TABLE "AgentMemory" ADD CONSTRAINT "AgentMemory_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentMemory" ADD CONSTRAINT "AgentMemory_agentId_tenantId_fkey"
    FOREIGN KEY ("agentId", "tenantId") REFERENCES "RegisteredAgent"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The closed vocabularies and bounds, held by the database too. The category
-- list is AGENT_MEMORY_CATEGORIES in src/lib/agentic/memory/categories.ts; a
-- unit test holds the two equal. Personal and health categories are on neither.
ALTER TABLE "AgentMemory" ADD CONSTRAINT "AgentMemory_shape" CHECK (
    "category" IN ('FACT', 'PREFERENCE', 'PROCEDURE', 'OUTCOME')
    AND "guardVerdict" IN ('CLEAN', 'REDACTED')
    AND "embeddingDims" >= 1 AND "embeddingDims" <= 8192
    AND "textDigest" ~ '^[0-9a-f]{64}$'
    AND length("embeddingRevision") BETWEEN 1 AND 128
    AND "policyCardVersion" >= 0
    AND ("profileVersion" IS NULL OR "profileVersion" >= 1)
    AND "expiresAt" > "createdAt"
    AND ("supersedesId" IS NULL OR "supersedesId" <> "id")
);

-- Append-only, for every role. Admitted: the one-time supersede stamp (NULL to
-- a time, every other column unchanged), and the key-rotation sweeps' re-wrap
-- of the two encrypted columns (ciphertext to v2: ciphertext, every other
-- column unchanged). Anything else, a stamp cleared or moved included, raises.
CREATE OR REPLACE FUNCTION agent_memory_append_only() RETURNS trigger AS $$
BEGIN
    IF OLD."supersededAt" IS NULL AND NEW."supersededAt" IS NOT NULL
        AND (to_jsonb(NEW) - 'supersededAt') = (to_jsonb(OLD) - 'supersededAt') THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'memoryText' - 'memoryEmbedding') = (to_jsonb(OLD) - 'memoryText' - 'memoryEmbedding')
        AND (NEW."memoryText" IS NOT DISTINCT FROM OLD."memoryText"
             OR (OLD."memoryText" ~ '^v[12]:' AND NEW."memoryText" ~ '^v2:'))
        AND (NEW."memoryEmbedding" IS NOT DISTINCT FROM OLD."memoryEmbedding"
             OR (OLD."memoryEmbedding" ~ '^v[12]:' AND NEW."memoryEmbedding" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'AGENT_MEMORY_APPEND_ONLY: a memory is never rewritten; write a new one that supersedes it'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_memory_append_only ON "AgentMemory";
CREATE TRIGGER agent_memory_append_only
    BEFORE UPDATE ON "AgentMemory"
    FOR EACH ROW EXECUTE FUNCTION agent_memory_append_only();

-- A memory supersedes only a memory of the SAME agent in the same tenant. Read
-- under the writer's own RLS, so another tenant's row is never found.
CREATE OR REPLACE FUNCTION agent_memory_supersedes_own_agent() RETURNS trigger AS $$
BEGIN
    IF NEW."supersedesId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "AgentMemory" m
         WHERE m."id" = NEW."supersedesId"
           AND m."tenantId" = NEW."tenantId"
           AND m."agentId" = NEW."agentId"
    ) THEN
        RAISE EXCEPTION 'AGENT_MEMORY_SUPERSEDES_OTHER_AGENT: a memory supersedes only a memory of its own agent'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_memory_supersedes_own_agent ON "AgentMemory";
CREATE TRIGGER agent_memory_supersedes_own_agent
    BEFORE INSERT ON "AgentMemory"
    FOR EACH ROW EXECUTE FUNCTION agent_memory_supersedes_own_agent();

-- UPDATE is granted because the supersede stamp is an UPDATE; the trigger above
-- confines it. DELETE is a person's outright removal.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AgentMemory" TO app_user;
    END IF;
END
$$;

ALTER TABLE "AgentMemory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentMemory" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "AgentMemory";
CREATE POLICY tenant_isolation ON "AgentMemory"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS tenant_isolation_insert ON "AgentMemory";
CREATE POLICY tenant_isolation_insert ON "AgentMemory"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS superuser_bypass ON "AgentMemory";
CREATE POLICY superuser_bypass ON "AgentMemory"
    USING (current_setting('role') != 'app_user');
