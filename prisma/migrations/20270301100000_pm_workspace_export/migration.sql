-- Islestone module 8.3a: "Export everything" in the PM module's settings. One new enum
-- and one new table; nothing that is there is changed, so the previous release runs
-- beside it without noticing.
--
-- 1) Prisma's DDL.
-- 2) The CHECKs: a row is finished whole, says why it failed, and its JSON has its shape.
-- 3) One export under way for a workspace at a time.
-- 4) Grants: a row is never deleted by a request; it goes with its workspace.
-- 5) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-workspace-export.test.ts).

-- ─── 1) Type and table ────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."WorkspaceExportStatus" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "pm"."WorkspaceExport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" "pm"."WorkspaceExportStatus" NOT NULL DEFAULT 'QUEUED',
    "requestedByUserId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "progressedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "runNumber" INTEGER NOT NULL DEFAULT 0,
    "runsWithoutPart" INTEGER NOT NULL DEFAULT 0,
    "nextKind" TEXT,
    "nextCursor" TEXT,
    "rowCountsJson" JSONB NOT NULL DEFAULT '{}',
    "partsJson" JSONB NOT NULL DEFAULT '[]',
    "failureCode" TEXT,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "WorkspaceExport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkspaceExport_tenantId_requestedAt_idx" ON "pm"."WorkspaceExport"("tenantId", "requestedAt");

-- AddForeignKey
ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECKs ────────────────────────────────────────────────────

ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_finished_whole"
    CHECK (("status" IN ('READY', 'FAILED', 'EXPIRED')) = ("finishedAt" IS NOT NULL));
ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_failure_named"
    CHECK (("status" = 'FAILED') = ("failureCode" IS NOT NULL) AND ("failureCode" IS NULL OR "failureCode" ~ '^[A-Z_]{1,40}$'));
ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_expired_removed"
    CHECK ("status" <> 'EXPIRED' OR "removedAt" IS NOT NULL);
ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_runs_counted"
    CHECK ("runNumber" >= 0 AND "runsWithoutPart" >= 0 AND "runsWithoutPart" <= "runNumber");
ALTER TABLE "pm"."WorkspaceExport" ADD CONSTRAINT "WorkspaceExport_json_shapes"
    CHECK (jsonb_typeof("rowCountsJson") = 'object' AND jsonb_typeof("partsJson") = 'array');

-- ─── 3) One under way at a time ───────────────────────────────────
CREATE UNIQUE INDEX "WorkspaceExport_one_under_way" ON "pm"."WorkspaceExport"("tenantId") WHERE "finishedAt" IS NULL;

-- ─── 4) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."WorkspaceExport" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."WorkspaceExport" FROM app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."WorkspaceExport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."WorkspaceExport" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."WorkspaceExport" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."WorkspaceExport" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."WorkspaceExport" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."WorkspaceExport" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
