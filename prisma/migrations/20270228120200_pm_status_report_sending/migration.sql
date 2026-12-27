-- Islestone module 7.4c: a status report's recipient list, its schedule, and what was
-- sent. Three new columns on `StatusReportDefinition` (two nullable, one with a
-- constant default, so no row is rewritten), one new table, and the list of the types
-- a person may ask an email at once for. The previous release reads none of them.
--
-- 1) Prisma's DDL.
-- 2) The CHECK that a sending is recorded whole, and the preferences' CHECK.
-- 3) Grants: a sending is never deleted by a request; it goes with its report.
-- 4) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-status-report-sending.test.ts).

-- ─── 1) Columns and table ─────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."StatusReportDefinition" ADD COLUMN "recipientListId" TEXT,
    ADD COLUMN "autoDraft" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "autoDraftedTo" DATE;

-- CreateTable
CREATE TABLE "pm"."StatusReportSend" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "recipientListId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "peopleCount" INTEGER,
    "emailCount" INTEGER,

    CONSTRAINT "StatusReportSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StatusReportDefinition_tenantId_recipientListId_idx" ON "pm"."StatusReportDefinition"("tenantId", "recipientListId");

-- CreateIndex
CREATE INDEX "StatusReportDefinition_tenantId_autoDraft_id_idx" ON "pm"."StatusReportDefinition"("tenantId", "autoDraft", "id");

-- CreateIndex
CREATE INDEX "StatusReportSend_tenantId_sentAt_createdAt_idx" ON "pm"."StatusReportSend"("tenantId", "sentAt", "createdAt");

-- CreateIndex
CREATE INDEX "StatusReportSend_tenantId_recipientListId_idx" ON "pm"."StatusReportSend"("tenantId", "recipientListId");

-- CreateIndex
CREATE UNIQUE INDEX "StatusReportSend_reportId_tenantId_key" ON "pm"."StatusReportSend"("reportId", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."StatusReportSend" ADD CONSTRAINT "StatusReportSend_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReportSend" ADD CONSTRAINT "StatusReportSend_reportId_tenantId_fkey" FOREIGN KEY ("reportId", "tenantId") REFERENCES "pm"."StatusReport"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- Deferred: a project's purge deletes its lists one step before its reports' sendings,
-- in one transaction, and only what is left at its end counts.
ALTER TABLE "pm"."StatusReportSend" ADD CONSTRAINT "StatusReportSend_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- ─── 2) CHECKs ────────────────────────────────────────────────────

-- Sent whole or not at all, and no fewer people than emails.
ALTER TABLE "pm"."StatusReportSend" ADD CONSTRAINT "StatusReportSend_sent_whole" CHECK (
    num_nonnulls("sentAt", "peopleCount", "emailCount") IN (0, 3)
    AND ("sentAt" IS NULL OR ("emailCount" >= 0 AND "peopleCount" >= "emailCount"))
);

-- The list equals the `immediate` types of `src/lib/modules/pm/notification-preferences.ts`.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE', 'PM_WORK_ITEM_COMMENTED', 'PM_CHECKLIST_SIGN_OFF_REQUESTED', 'PM_CHECKLIST_RECORD_COMPLETED', 'PM_DELEGATE_STARTED', 'PM_DELEGATE_QUESTION', 'PM_DELEGATE_ENDED', 'PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED'));

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."StatusReportSend" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."StatusReportSend" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."StatusReportSend" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."StatusReportSend" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."StatusReportSend" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."StatusReportSend" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."StatusReportSend" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."StatusReportSend" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
