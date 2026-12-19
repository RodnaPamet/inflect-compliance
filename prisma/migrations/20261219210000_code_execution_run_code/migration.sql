-- Agent code execution, Step 3: the `run_code` tool
-- (docs/agent-code-execution-design.md, "Data out", "Capacity and the gateway").
--
-- Two additions, both reached by nothing in production until Step 6 flips the
-- brake `CODE_EXECUTION_ACTIVE` (a source constant, false), and Step 4 offers
-- the tool to an agent at all:
--
--   1. "AgentRunCodeArtefact": the files a `run_code` call left in /work/out,
--      stored ENCRYPTED (Epic B manifest: codeFileName, codeFileContent) as
--      artefacts of the run. Tenant-scoped with RLS, written once, cascading
--      from its run and its tenant.
--
--   2. The capacity claim: "WorkflowRun"."codeSandboxClaimedAt", written only by
--      two SECURITY DEFINER functions that count across tenants under one
--      advisory lock (RLS would hide the other tenants' rows from app_user):
--      at most 2 code sandboxes deployment-wide and 1 per workspace, refused
--      (never queued) over either. The claim is taken BEFORE the gateway is
--      started and the sandbox created, so the count must see a claim that has
--      no lease yet; a run holds a slot while it has a live code lease, or
--      while it is RUNNING with a claim younger than the claim window.
--
-- READERS BEFORE WRITERS. The new column is nullable with no default and is
-- read by nothing an older client selects; the new table is read only by this
-- build. No enum value is added.

-- ─── 1. The capacity claim column ──────────────────────────────────────────

ALTER TABLE "WorkflowRun" ADD COLUMN "codeSandboxClaimedAt" TIMESTAMP(3);

-- The claim function's read of pending claims (declared in the schema, so the
-- fresh-database drift check sees it on both sides).
CREATE INDEX "WorkflowRun_codeSandboxClaimedAt_idx" ON "WorkflowRun"("codeSandboxClaimedAt");

-- ─── 2. The artefact table ─────────────────────────────────────────────────

CREATE TABLE "AgentRunCodeArtefact" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepSeq" INTEGER,
    "codeFileName" TEXT NOT NULL,
    "codeFileContent" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentRunCodeArtefact_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentRunCodeArtefact_tenantId_runId_createdAt_idx"
    ON "AgentRunCodeArtefact"("tenantId", "runId", "createdAt");

ALTER TABLE "AgentRunCodeArtefact" ADD CONSTRAINT "AgentRunCodeArtefact_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentRunCodeArtefact" ADD CONSTRAINT "AgentRunCodeArtefact_runId_tenantId_fkey"
    FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The read-back's own bounds, held by the database too: 5 MiB per call in
-- total, so no one file is larger; a hex digest; a ledger position.
ALTER TABLE "AgentRunCodeArtefact" ADD CONSTRAINT "AgentRunCodeArtefact_shape" CHECK (
    "byteSize" >= 0 AND "byteSize" <= 5242880
    AND "sha256" ~ '^[0-9a-f]{64}$'
    AND ("stepSeq" IS NULL OR "stepSeq" >= 0)
);

-- Written once, for every role. The one admitted change is the key-rotation
-- sweeps' re-wrap of the two encrypted columns: ciphertext to v2: ciphertext,
-- every other column unchanged.
CREATE OR REPLACE FUNCTION agent_run_code_artefact_written_once() RETURNS trigger AS $$
BEGIN
    IF (to_jsonb(NEW) - 'codeFileName' - 'codeFileContent') = (to_jsonb(OLD) - 'codeFileName' - 'codeFileContent')
        AND (NEW."codeFileName" IS NOT DISTINCT FROM OLD."codeFileName"
             OR (OLD."codeFileName" ~ '^v[12]:' AND NEW."codeFileName" ~ '^v2:'))
        AND (NEW."codeFileContent" IS NOT DISTINCT FROM OLD."codeFileContent"
             OR (OLD."codeFileContent" ~ '^v[12]:' AND NEW."codeFileContent" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'AGENT_RUN_CODE_ARTEFACT_WRITTEN_ONCE: a run''s code artefact is written once and never changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_run_code_artefact_written_once ON "AgentRunCodeArtefact";
CREATE TRIGGER agent_run_code_artefact_written_once
    BEFORE UPDATE ON "AgentRunCodeArtefact"
    FOR EACH ROW EXECUTE FUNCTION agent_run_code_artefact_written_once();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "AgentRunCodeArtefact" TO app_user;
        REVOKE UPDATE, DELETE ON "AgentRunCodeArtefact" FROM app_user;
    END IF;
END
$$;

ALTER TABLE "AgentRunCodeArtefact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentRunCodeArtefact" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "AgentRunCodeArtefact";
CREATE POLICY tenant_isolation ON "AgentRunCodeArtefact"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS tenant_isolation_insert ON "AgentRunCodeArtefact";
CREATE POLICY tenant_isolation_insert ON "AgentRunCodeArtefact"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);

DROP POLICY IF EXISTS superuser_bypass ON "AgentRunCodeArtefact";
CREATE POLICY superuser_bypass ON "AgentRunCodeArtefact"
    USING (current_setting('role') != 'app_user');

-- ─── 3. The claim and its release ──────────────────────────────────────────
--
-- Answers CLAIMED, TENANT_CAP, DEPLOYMENT_CAP or NOT_HELD. The caller must
-- hold the run (its lease token, RUNNING, unexpired) in the tenant bound on
-- the transaction. A run that already holds a slot (a live code lease of its
-- own) is CLAIMED again: it is not counted against itself.

CREATE OR REPLACE FUNCTION code_sandbox_claim_slot(
    p_tenant_id TEXT,
    p_run_id TEXT,
    p_lease TEXT,
    p_tenant_cap INTEGER,
    p_deployment_cap INTEGER,
    p_window_seconds INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_held       BOOLEAN;
    v_tenant     INTEGER;
    v_deployment INTEGER;
BEGIN
    IF p_tenant_id IS NULL OR p_run_id IS NULL OR p_lease IS NULL
       OR current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id THEN
        RETURN 'NOT_HELD';
    END IF;
    IF p_tenant_cap IS NULL OR p_tenant_cap < 1 OR p_deployment_cap IS NULL OR p_deployment_cap < p_tenant_cap
       OR p_window_seconds IS NULL OR p_window_seconds < 1 THEN
        RAISE EXCEPTION 'CODE_SANDBOX_CAPS_INVALID: tenant cap %, deployment cap %, window %',
            p_tenant_cap, p_deployment_cap, p_window_seconds;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('code-sandbox-capacity'));

    SELECT EXISTS (
        SELECT 1 FROM "WorkflowRun"
         WHERE "id" = p_run_id AND "tenantId" = p_tenant_id
           AND "status" = 'RUNNING'
           AND "leaseHolder" = p_lease AND "leaseExpiresAt" > now()
    ) INTO v_held;
    IF NOT v_held THEN
        RETURN 'NOT_HELD';
    END IF;

    -- Every OTHER run holding a slot: a live code lease (a sandbox that exists,
    -- whatever its run's state), or a fresh claim on a RUNNING run (a sandbox
    -- being made). One row per run, so a run with both counts once.
    WITH holders AS (
        SELECT l."runId" AS run_id, l."tenantId" AS tenant_id
          FROM "OpenShellSandboxLease" l
         WHERE l."ownerJob" = 'agent-code-execution' AND l."runId" IS NOT NULL
        UNION
        SELECT r."id", r."tenantId"
          FROM "WorkflowRun" r
         WHERE r."codeSandboxClaimedAt" IS NOT NULL
           AND r."codeSandboxClaimedAt" > now() - make_interval(secs => p_window_seconds)
           AND r."status" = 'RUNNING'
    )
    SELECT count(*) FILTER (WHERE tenant_id = p_tenant_id), count(*)
      INTO v_tenant, v_deployment
      FROM holders
     WHERE run_id <> p_run_id;

    IF v_tenant >= p_tenant_cap THEN
        RETURN 'TENANT_CAP';
    END IF;
    IF v_deployment >= p_deployment_cap THEN
        RETURN 'DEPLOYMENT_CAP';
    END IF;

    UPDATE "WorkflowRun" SET "codeSandboxClaimedAt" = now()
     WHERE "id" = p_run_id AND "tenantId" = p_tenant_id AND "leaseHolder" = p_lease;
    RETURN 'CLAIMED';
END;
$$;

-- Clear the run's pending claim, so a claim whose sandbox was never made (the
-- gateway would not start, the create failed) or has gone stops holding the
-- slot before the window passes. A live lease keeps holding it regardless.
CREATE OR REPLACE FUNCTION code_sandbox_release_slot(
    p_tenant_id TEXT,
    p_run_id TEXT,
    p_lease TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_tenant_id IS NULL OR p_run_id IS NULL OR p_lease IS NULL
       OR current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant_id THEN
        RETURN;
    END IF;
    UPDATE "WorkflowRun" SET "codeSandboxClaimedAt" = NULL
     WHERE "id" = p_run_id AND "tenantId" = p_tenant_id AND "leaseHolder" = p_lease
       AND "codeSandboxClaimedAt" IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION code_sandbox_claim_slot(TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION code_sandbox_release_slot(TEXT, TEXT, TEXT) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT EXECUTE ON FUNCTION code_sandbox_claim_slot(TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER) TO app_user;
        GRANT EXECUTE ON FUNCTION code_sandbox_release_slot(TEXT, TEXT, TEXT) TO app_user;
    END IF;
END
$$;

DO $$
BEGIN
    IF (SELECT count(*) FROM pg_proc
         WHERE proname IN ('code_sandbox_claim_slot', 'code_sandbox_release_slot')
           AND pronamespace = 'public'::regnamespace
           AND prosecdef) <> 2 THEN
        RAISE EXCEPTION 'code execution Step 3: both capacity functions must be SECURITY DEFINER';
    END IF;
END $$;
