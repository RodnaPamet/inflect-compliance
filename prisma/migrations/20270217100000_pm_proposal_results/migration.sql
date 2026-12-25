-- Islestone module 6.2b: what approving an agent's proposal made, in the `pm`
-- schema. One new table and nothing else: no existing row or index changes.
--
-- A row is written in the transaction that makes the work item or the comment,
-- so an approval retried finds it and makes nothing twice. It names the
-- platform's proposal without a foreign key: the queue keeps its own rows, and
-- a purge of either never waits on the other. It goes with the item, with the
-- comment and with the workspace.

-- ─── 1) Table ─────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."PmProposalResult" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "commentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PmProposalResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PmProposalResult_tenantId_proposalId_key" ON "pm"."PmProposalResult"("tenantId", "proposalId");

-- CreateIndex
CREATE INDEX "PmProposalResult_workItemId_tenantId_idx" ON "pm"."PmProposalResult"("workItemId", "tenantId");

-- CreateIndex
CREATE INDEX "PmProposalResult_commentId_workItemId_tenantId_idx" ON "pm"."PmProposalResult"("commentId", "workItemId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."PmProposalResult" ADD CONSTRAINT "PmProposalResult_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmProposalResult" ADD CONSTRAINT "PmProposalResult_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PmProposalResult" ADD CONSTRAINT "PmProposalResult_commentId_workItemId_tenantId_fkey" FOREIGN KEY ("commentId", "workItemId", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) Grants: written once, never changed ───────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, DELETE ON "pm"."PmProposalResult" TO app_user;
        REVOKE UPDATE, TRUNCATE ON "pm"."PmProposalResult" FROM app_user;
    END IF;
END
$$;

-- ─── 3) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."PmProposalResult" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."PmProposalResult" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."PmProposalResult" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."PmProposalResult" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."PmProposalResult" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."PmProposalResult" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
