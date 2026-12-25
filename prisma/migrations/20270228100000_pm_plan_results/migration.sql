-- Islestone module 7.1a: what approving an agent's plan of a project made, in
-- the `pm` schema. Two new tables and nothing else: no existing row, column or
-- index changes. The foreign keys take a short lock on Project, WorkItem and
-- Milestone while they are declared, and check no row, since both tables are
-- empty.
--
-- `PmPlanResult` is written in the transaction that makes the plan, so an
-- approval retried finds it and makes nothing twice. It names the platform's
-- proposal without a foreign key: the queue keeps its own rows, and a purge of
-- either never waits on the other. `PmPlanResultRecord` names each work item and
-- each milestone the plan made, and goes with it.

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."PmPlanResult" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "milestoneCount" INTEGER NOT NULL,
    "linkCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmPlanResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."PmPlanResultRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "planResultId" TEXT NOT NULL,
    "workItemId" TEXT,
    "milestoneId" TEXT,

    CONSTRAINT "PmPlanResultRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PmPlanResult_projectId_tenantId_idx" ON "pm"."PmPlanResult"("projectId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmPlanResult_id_tenantId_key" ON "pm"."PmPlanResult"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmPlanResult_tenantId_proposalId_key" ON "pm"."PmPlanResult"("tenantId", "proposalId");

-- CreateIndex
CREATE INDEX "PmPlanResultRecord_tenantId_idx" ON "pm"."PmPlanResultRecord"("tenantId");

-- CreateIndex
CREATE INDEX "PmPlanResultRecord_planResultId_tenantId_idx" ON "pm"."PmPlanResultRecord"("planResultId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmPlanResultRecord_workItemId_tenantId_key" ON "pm"."PmPlanResultRecord"("workItemId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "PmPlanResultRecord_milestoneId_tenantId_key" ON "pm"."PmPlanResultRecord"("milestoneId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResult" ADD CONSTRAINT "PmPlanResult_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResult" ADD CONSTRAINT "PmPlanResult_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResultRecord" ADD CONSTRAINT "PmPlanResultRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResultRecord" ADD CONSTRAINT "PmPlanResultRecord_planResultId_tenantId_fkey" FOREIGN KEY ("planResultId", "tenantId") REFERENCES "pm"."PmPlanResult"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResultRecord" ADD CONSTRAINT "PmPlanResultRecord_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmPlanResultRecord" ADD CONSTRAINT "PmPlanResultRecord_milestoneId_tenantId_fkey" FOREIGN KEY ("milestoneId", "tenantId") REFERENCES "pm"."Milestone"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row names one work item or one milestone, never both and never neither.
ALTER TABLE "pm"."PmPlanResultRecord" ADD CONSTRAINT "PmPlanResultRecord_names_one" CHECK (num_nonnulls("workItemId", "milestoneId") = 1);

-- ─── 2) Grants: written once, never changed ───────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, DELETE ON "pm"."PmPlanResult", "pm"."PmPlanResultRecord" TO app_user;
        REVOKE UPDATE, TRUNCATE ON "pm"."PmPlanResult", "pm"."PmPlanResultRecord" FROM app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."PmPlanResult" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PmPlanResult" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."PmPlanResult" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."PmPlanResult" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."PmPlanResult" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."PmPlanResult" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "pm"."PmPlanResultRecord" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PmPlanResultRecord" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."PmPlanResultRecord" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."PmPlanResultRecord" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."PmPlanResultRecord" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."PmPlanResultRecord" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
