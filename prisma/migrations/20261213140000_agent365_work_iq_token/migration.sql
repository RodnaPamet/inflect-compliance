-- Microsoft Agent 365, Step 5a (#6340): a member's Microsoft delegated token
-- for Work IQ, held for one run only (owner decisions of 2026-12-13).
--
-- Additive: one new table, one trigger function, one trigger. A previous build
-- neither reads nor writes any of them.

CREATE TABLE "Agent365WorkIqToken" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "entraObjectId" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "runId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Agent365WorkIqToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Agent365WorkIqToken_id_tenantId_key" ON "Agent365WorkIqToken"("id", "tenantId");
CREATE UNIQUE INDEX "Agent365WorkIqToken_runId_tenantId_key" ON "Agent365WorkIqToken"("runId", "tenantId");
CREATE INDEX "Agent365WorkIqToken_tenantId_userId_idx" ON "Agent365WorkIqToken"("tenantId", "userId");
CREATE INDEX "Agent365WorkIqToken_tenantId_expiresAt_idx" ON "Agent365WorkIqToken"("tenantId", "expiresAt");

-- At most one STAGED token per member per workspace. Prisma cannot spell a
-- partial unique index, so it lives here only.
CREATE UNIQUE INDEX "Agent365WorkIqToken_staged_one_per_member"
    ON "Agent365WorkIqToken"("tenantId", "userId") WHERE "runId" IS NULL;

ALTER TABLE "Agent365WorkIqToken" ADD CONSTRAINT "Agent365WorkIqToken_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365WorkIqToken" ADD CONSTRAINT "Agent365WorkIqToken_runId_tenantId_fkey"
    FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Claimed means by a run, at a time; staged means neither.
ALTER TABLE "Agent365WorkIqToken" ADD CONSTRAINT "Agent365WorkIqToken_claim_shape"
    CHECK (("runId" IS NULL) = ("claimedAt" IS NULL));

-- ═══════════════════════════════════════════════════════════════════
--  Erased when its run settles
-- ═══════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER for the reason `agent365_telemetry_enqueue` is: a status
-- writer without `app.tenant_id` (the reaper, a cross-tenant job) would see no
-- row under FORCE RLS, and the token would outlive its run silently. It
-- deletes only the settling run's own token.
CREATE OR REPLACE FUNCTION agent365_work_iq_token_erase() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM "Agent365WorkIqToken"
     WHERE "runId" = NEW."id" AND "tenantId" = NEW."tenantId";
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS workflow_run_agent365_work_iq_token_erase ON "WorkflowRun";
CREATE TRIGGER workflow_run_agent365_work_iq_token_erase
    AFTER UPDATE OF "status" ON "WorkflowRun"
    FOR EACH ROW
    WHEN (
        OLD."status" IS DISTINCT FROM NEW."status"
        AND NEW."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    )
    EXECUTE FUNCTION agent365_work_iq_token_erase();

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
         WHERE proname = 'agent365_work_iq_token_erase'
           AND pronamespace = 'public'::regnamespace
           AND prosecdef
    ) THEN
        RAISE EXCEPTION '#6340: agent365_work_iq_token_erase must be SECURITY DEFINER';
    END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════
--
-- app_user writes and deletes through the one usecase (stage, claim,
-- disconnect, expiry).
GRANT SELECT, INSERT, UPDATE, DELETE ON "Agent365WorkIqToken" TO app_user;
ALTER TABLE "Agent365WorkIqToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent365WorkIqToken" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Agent365WorkIqToken";
CREATE POLICY tenant_isolation ON "Agent365WorkIqToken"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Agent365WorkIqToken";
CREATE POLICY tenant_isolation_insert ON "Agent365WorkIqToken"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Agent365WorkIqToken";
CREATE POLICY superuser_bypass ON "Agent365WorkIqToken"
    USING (current_setting('role') != 'app_user');
