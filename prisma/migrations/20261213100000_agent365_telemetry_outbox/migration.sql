-- Microsoft Agent 365, Step 3a (#6338): the owner's opt-in to sending agent
-- runs to Agent 365 observability, and the outbox a settled run writes.
--
-- Additive: three nullable or defaulted columns, one new table, one trigger
-- function and two triggers. A previous build neither reads nor writes any of
-- them, and the opt-in defaults to off, so the trigger inserts nothing until
-- an owner turns it on.

-- ═══════════════════════════════════════════════════════════════════
--  The opt-in, and the acknowledgement it requires
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN "agent365TelemetryEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "agent365TelemetryAcknowledgedAt" TIMESTAMP(3),
    ADD COLUMN "agent365TelemetryAcknowledgedByUserId" TEXT;

-- On means acknowledged, by somebody, at a time. Off keeps the last
-- acknowledgement as a record.
ALTER TABLE "TenantSecuritySettings" ADD CONSTRAINT "TenantSecuritySettings_agent365_telemetry_acknowledged"
    CHECK (
        NOT "agent365TelemetryEnabled"
        OR ("agent365TelemetryAcknowledgedAt" IS NOT NULL AND "agent365TelemetryAcknowledgedByUserId" IS NOT NULL)
    );

-- ═══════════════════════════════════════════════════════════════════
--  The outbox
-- ═══════════════════════════════════════════════════════════════════

CREATE TABLE "Agent365TelemetryExport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "registeredAgentId" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcomeReason" TEXT,
    "spanCount" INTEGER,
    "routedSpanCount" INTEGER,
    "correlationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "Agent365TelemetryExport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Agent365TelemetryExport_tenantId_status_nextAttemptAt_idx"
    ON "Agent365TelemetryExport"("tenantId", "status", "nextAttemptAt");
CREATE INDEX "Agent365TelemetryExport_identityId_tenantId_idx"
    ON "Agent365TelemetryExport"("identityId", "tenantId");
CREATE INDEX "Agent365TelemetryExport_tenantId_registeredAgentId_idx"
    ON "Agent365TelemetryExport"("tenantId", "registeredAgentId");
CREATE UNIQUE INDEX "Agent365TelemetryExport_id_tenantId_key"
    ON "Agent365TelemetryExport"("id", "tenantId");
CREATE UNIQUE INDEX "Agent365TelemetryExport_runId_tenantId_key"
    ON "Agent365TelemetryExport"("runId", "tenantId");

ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_runId_tenantId_fkey"
    FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_identityId_tenantId_fkey"
    FOREIGN KEY ("identityId", "tenantId") REFERENCES "AgentEntraIdentity"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A closed set of statuses; PENDING and only PENDING is unsettled; counts are
-- never negative and never more routed than sent.
ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_status_known"
    CHECK ("status" IN ('PENDING', 'SENT', 'REJECTED', 'REFUSED', 'FAILED', 'NOT_ELIGIBLE', 'CANCELLED'));
ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_settled_shape"
    CHECK (("status" = 'PENDING') = ("settledAt" IS NULL));
ALTER TABLE "Agent365TelemetryExport" ADD CONSTRAINT "Agent365TelemetryExport_counts_shape"
    CHECK (
        "attempts" >= 0
        AND ("spanCount" IS NULL OR "spanCount" >= 0)
        AND ("routedSpanCount" IS NULL OR ("routedSpanCount" >= 0 AND "spanCount" IS NOT NULL AND "routedSpanCount" <= "spanCount"))
    );

-- ═══════════════════════════════════════════════════════════════════
--  The trigger: a settled run of an agent with an ACTIVE identity, in a
--  workspace that turned the export on, is one outbox row
-- ═══════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER, so the settings and identity reads see their rows whatever
-- context the status writer holds: a tenant write runs as app_user under FORCE
-- RLS, and a writer without `app.tenant_id` (the reaper, a cross-tenant job)
-- would otherwise see nothing and the export would be lost silently (the
-- lesson of #5187, as for `a2a_push_enqueue`). It reads only the run's own
-- tenant's rows and writes only into that tenant. One row per run: a second
-- terminal write (a no-op late settle) inserts nothing.
CREATE OR REPLACE FUNCTION agent365_telemetry_enqueue() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO "Agent365TelemetryExport"
        ("id", "tenantId", "runId", "registeredAgentId", "identityId", "status", "nextAttemptAt", "createdAt")
    SELECT 'a3t_' || replace(gen_random_uuid()::text, '-', ''), NEW."tenantId", NEW."id", i."registeredAgentId", i."id",
           'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "TenantSecuritySettings" s
      JOIN "AgentEntraIdentity" i
        ON i."tenantId" = s."tenantId"
       AND i."registeredAgentId" = NEW."agentId"
       AND i."state" = 'ACTIVE'
     WHERE s."tenantId" = NEW."tenantId"
       AND s."agent365TelemetryEnabled"
    ON CONFLICT ("runId", "tenantId") DO NOTHING;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS workflow_run_agent365_telemetry ON "WorkflowRun";
CREATE TRIGGER workflow_run_agent365_telemetry
    AFTER UPDATE OF "status" ON "WorkflowRun"
    FOR EACH ROW
    WHEN (
        OLD."status" IS DISTINCT FROM NEW."status"
        AND NEW."agentId" IS NOT NULL
        AND NEW."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    )
    EXECUTE FUNCTION agent365_telemetry_enqueue();

-- A run written already settled (no status UPDATE ever follows) is a settled run too.
DROP TRIGGER IF EXISTS workflow_run_agent365_telemetry_insert ON "WorkflowRun";
CREATE TRIGGER workflow_run_agent365_telemetry_insert
    AFTER INSERT ON "WorkflowRun"
    FOR EACH ROW
    WHEN (
        NEW."agentId" IS NOT NULL
        AND NEW."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    )
    EXECUTE FUNCTION agent365_telemetry_enqueue();

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
         WHERE proname = 'agent365_telemetry_enqueue'
           AND pronamespace = 'public'::regnamespace
           AND prosecdef
    ) THEN
        RAISE EXCEPTION '#6338: agent365_telemetry_enqueue must be SECURITY DEFINER';
    END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════
--
-- app_user may read and update an export (the exporter settles it; the opt-in
-- writer cancels pending ones). It may not insert one, which only the trigger
-- does, or delete one: the tenant purge and the run's cascade remove them.
GRANT SELECT, UPDATE ON "Agent365TelemetryExport" TO app_user;
ALTER TABLE "Agent365TelemetryExport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent365TelemetryExport" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Agent365TelemetryExport";
CREATE POLICY tenant_isolation ON "Agent365TelemetryExport"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Agent365TelemetryExport";
CREATE POLICY tenant_isolation_insert ON "Agent365TelemetryExport"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Agent365TelemetryExport";
CREATE POLICY superuser_bypass ON "Agent365TelemetryExport"
    USING (current_setting('role') != 'app_user');
