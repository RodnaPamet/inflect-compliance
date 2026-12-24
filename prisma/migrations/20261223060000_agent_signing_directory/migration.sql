-- Phase 2.4 of docs/ai-architecture/mastercard-agent-pay.md: WHERE AN AGENT
-- PUBLISHES ITS SIGNING KEYS.
--
--   AgentSigningDirectory  one agent's Web Bot Auth key directory, as a person
--                          recorded it, and what the last read of it found.
--
-- It is a check of an identity, never an authority: nothing reads a grant, a
-- limit or a scope from it. The usecase
-- (`src/app-layer/usecases/agent-signing-directory.ts`) refuses first; this
-- migration holds what a database can hold below it:
--
--   * the URL is the one well-known path on an https host, with no port, no
--     credentials, no query and no fragment, so the column can carry no secret
--     (CHECK);
--   * a recorded read agrees with itself: an outcome only with a time, a status
--     only for HTTP_ERROR, keys only with a valid read (CHECK);
--   * no directory is recorded for a RETIRED agent (trigger, the shared
--     `agent_retired_refuses_authority`).
--
-- "lastOutcome" is TEXT with a CHECK rather than an enum: a value added to an
-- enum later needs two deploys, a widened CHECK needs one.
--
-- ROLLING-DEPLOY SAFETY. Forward-only and additive: one NEW table and one
-- trigger on it. The previous image never reads or writes it.

-- CreateTable
CREATE TABLE "AgentSigningDirectory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "directoryUrl" TEXT NOT NULL,
    "setByUserId" TEXT NOT NULL,
    "setAt" TIMESTAMP(3) NOT NULL,
    "lastCheckedAt" TIMESTAMP(3),
    "lastOutcome" TEXT,
    "lastHttpStatus" INTEGER,
    "lastValidAt" TIMESTAMP(3),
    "keyIds" TEXT[],
    "failedDailyChecks" INTEGER NOT NULL DEFAULT 0,
    "lastDailyCheckOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentSigningDirectory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentSigningDirectory_id_tenantId_key" ON "AgentSigningDirectory"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSigningDirectory_tenantId_agentId_key" ON "AgentSigningDirectory"("tenantId", "agentId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSigningDirectory_agentId_tenantId_key" ON "AgentSigningDirectory"("agentId", "tenantId");

-- AddForeignKey
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: composite, so a directory can never describe another tenant's agent.
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_agentId_tenantId_fkey" FOREIGN KEY ("agentId", "tenantId") REFERENCES "RegisteredAgent"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── CHECKs ─────────────────────────────────────────────────────────

-- The shape `directoryUrlFrom` builds. The usecase refuses everything else
-- first; here it means no writer can store a query, a credential or a port.
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_url_shape"
    CHECK (
        "directoryUrl" ~ '^https://[a-z0-9.-]{3,253}/\.well-known/http-message-signatures-directory$'
    );

-- `SIGNING_DIRECTORY_OUTCOMES` in src/lib/agentic/signing-directory.ts.
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_outcome_known"
    CHECK (
        "lastOutcome" IS NULL
        OR "lastOutcome" IN (
            'VALID', 'NO_USABLE_KEY', 'REFUSED', 'HTTP_ERROR', 'WRONG_MEDIA_TYPE',
            'TOO_LARGE', 'MALFORMED', 'TIMEOUT', 'UNREACHABLE'
        )
    );

-- An outcome belongs to a read, and a status to an answer that carried one.
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_reading_shape"
    CHECK (
        ("lastCheckedAt" IS NULL) = ("lastOutcome" IS NULL)
        AND ("lastHttpStatus" IS NULL OR COALESCE("lastOutcome", '') = 'HTTP_ERROR')
        AND ("lastHttpStatus" IS NULL OR "lastHttpStatus" BETWEEN 100 AND 599)
        AND "failedDailyChecks" >= 0
        AND ("failedDailyChecks" = 0 OR "lastCheckedAt" IS NOT NULL)
    );

-- VALID MEANS AT LEAST ONE KEY. Keys and the time of the last valid read stand
-- or fall together, and a VALID last read is that read. Prisma emits a list
-- column as a nullable TEXT[]; a NULL list is no answer.
ALTER TABLE "AgentSigningDirectory" ADD CONSTRAINT "AgentSigningDirectory_valid_read_shape"
    CHECK (
        "keyIds" IS NOT NULL
        AND cardinality("keyIds") <= 100
        AND (cardinality("keyIds") > 0) = ("lastValidAt" IS NOT NULL)
        AND array_to_string("keyIds", ',', '?') ~ '^([A-Za-z0-9_-]{43}(,[A-Za-z0-9_-]{43})*)?$'
        AND (
            COALESCE("lastOutcome", '') <> 'VALID'
            OR ("lastValidAt" IS NOT DISTINCT FROM "lastCheckedAt" AND "failedDailyChecks" = 0)
        )
    );

-- ─── Trigger ────────────────────────────────────────────────────────

-- A retired agent signs nothing, so no directory is recorded or changed for it.
-- The shared function takes FOR SHARE on the agent row, which serialises the
-- write with retirement's status UPDATE (20261017235800). Recording what a read
-- found does not set "directoryUrl", so it is not asked.
DROP TRIGGER IF EXISTS agent_signing_directory_agent_not_retired ON "AgentSigningDirectory";
CREATE TRIGGER agent_signing_directory_agent_not_retired
    BEFORE INSERT OR UPDATE OF "directoryUrl" ON "AgentSigningDirectory"
    FOR EACH ROW EXECUTE FUNCTION agent_retired_refuses_authority();

-- ─── Privileges and row-level security ──────────────────────────────
--
-- `app_user` may delete here: clearing a directory removes the row, and the
-- hash-chained audit trail keeps who recorded it and who cleared it. Stated
-- rather than left to the default privileges (20260323180000).
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "AgentSigningDirectory" TO app_user;
    END IF;
END
$$;

ALTER TABLE "AgentSigningDirectory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentSigningDirectory" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "AgentSigningDirectory";
CREATE POLICY tenant_isolation ON "AgentSigningDirectory"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "AgentSigningDirectory";
CREATE POLICY tenant_isolation_insert ON "AgentSigningDirectory"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "AgentSigningDirectory";
CREATE POLICY superuser_bypass ON "AgentSigningDirectory"
    USING (current_setting('role') != 'app_user');
