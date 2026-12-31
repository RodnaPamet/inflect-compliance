-- Islestone module 8.4h: the firms people of a workspace come from, and a work item that
-- waits on one (module map, "As built (8.4h …)"), in the `pm` schema.
--
-- 1) The two tables, and the firm of an invitation that waits.
-- 2) Grants and row-level security with the module-visibility policy.
-- 3) The firm an item waits on: the columns, the CHECKs, the trigger that ends the wait,
--    and the transition record with the firm in it.
--
-- The previous release runs beside it. It does not know "waitingOnFirmId", so the trigger
-- of section 3 ends such a wait when that release closes the item or names a person in the
-- field; without it the CHECKs would refuse its write. Its own record of transitions goes
-- through the same function and carries the firm. Nothing is backfilled.
--
-- FORWARD-ONLY. Each construct has a test (tests/integration/pm-firm-tables.test.ts).

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."Firm" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "firmName" TEXT NOT NULL,
    "nameHash" TEXT NOT NULL,
    "retiredAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Firm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."FirmMember" (
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "firmId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FirmMember_pkey" PRIMARY KEY ("tenantId","userId")
);

-- AlterTable
ALTER TABLE "pm"."ProjectGuestInvite" ADD COLUMN     "firmId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Firm_id_tenantId_key" ON "pm"."Firm"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Firm_tenantId_nameHash_key" ON "pm"."Firm"("tenantId", "nameHash");

-- CreateIndex
CREATE INDEX "FirmMember_tenantId_firmId_idx" ON "pm"."FirmMember"("tenantId", "firmId");

-- CreateIndex
CREATE INDEX "ProjectGuestInvite_tenantId_firmId_idx" ON "pm"."ProjectGuestInvite"("tenantId", "firmId");

-- AddForeignKey
ALTER TABLE "pm"."Firm" ADD CONSTRAINT "Firm_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."FirmMember" ADD CONSTRAINT "FirmMember_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."FirmMember" ADD CONSTRAINT "FirmMember_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- NO ACTION, asked at the end of the statement: a workspace's cascade passes, and a firm
-- that somebody belongs to or that an item waits on is not deleted by itself.
-- AddForeignKey
ALTER TABLE "pm"."FirmMember" ADD CONSTRAINT "FirmMember_firmId_tenantId_fkey" FOREIGN KEY ("firmId", "tenantId") REFERENCES "pm"."Firm"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ProjectGuestInvite" ADD CONSTRAINT "ProjectGuestInvite_firmId_tenantId_fkey" FOREIGN KEY ("firmId", "tenantId") REFERENCES "pm"."Firm"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) Grants and row-level security ─────────────────────────────
-- A firm is retired, never deleted: no DELETE. The REVOKE is explicit because the schema's
-- default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        REVOKE ALL ON "pm"."Firm", "pm"."FirmMember" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."Firm" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."FirmMember" TO app_user;
    END IF;
END
$$;

ALTER TABLE "pm"."Firm" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."Firm" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."Firm" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."Firm" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."Firm" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."Firm" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "pm"."FirmMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."FirmMember" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."FirmMember" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."FirmMember" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."FirmMember" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."FirmMember" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

-- ─── 3) The firm an item waits on ─────────────────────────────────
--
-- One explicit transaction, its locks taken in the order an item's write takes them
-- ("WorkItem", then "WorkItemTransition" through the trigger), so it waits for a write under
-- way and cannot deadlock with one. The BEGIN is needed: Prisma 7 sends a file it can parse
-- statement by statement, each in a transaction of its own, and a column with no CHECK, or a
-- CHECK with no trigger, must never stand alone.
BEGIN;

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "waitingOnFirmId" TEXT;

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN     "waitingOnFirmId" TEXT;

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_waitingOnFirmId_stateCategory_dueDate_idx" ON "pm"."WorkItem"("tenantId", "waitingOnFirmId", "stateCategory", "dueDate");

-- AddForeignKey
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_waitingOnFirmId_tenantId_fkey" FOREIGN KEY ("waitingOnFirmId", "tenantId") REFERENCES "pm"."Firm"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- One of the two or neither, and a closed item waits on nobody (as the person's own CHECK
-- `WorkItem_waiting_on_open_only` says).
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_waiting_on_one"
    CHECK ("waitingOnFirmId" IS NULL OR "waitingOnUserId" IS NULL);
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_waiting_on_firm_open_only"
    CHECK ("stateCategory" NOT IN ('DONE', 'CANCELLED') OR "waitingOnFirmId" IS NULL);

-- A wait on a firm ends with the item, and where a person is named in its place. A trigger
-- and not only the code: a release that does not know the column closes items too, and every
-- way into a closed state ends it the same.
CREATE OR REPLACE FUNCTION "pm"."work_item_firm_wait_ends"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    NEW."waitingOnFirmId" := NULL;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_firm_wait_ends
    BEFORE UPDATE OF "stateCategory", "waitingOnUserId" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (NEW."waitingOnFirmId" IS NOT NULL AND (
        NEW."stateCategory" IN ('DONE', 'CANCELLED')
        OR (NEW."waitingOnUserId" IS NOT NULL AND NEW."waitingOnUserId" IS DISTINCT FROM OLD."waitingOnUserId")
    ))
    EXECUTE FUNCTION "pm"."work_item_firm_wait_ends"();

-- The function and the trigger of 7.0 (20270218120000_pm_due_date_history) with the firm in
-- the row, in `dates_only` and among the columns that fire it.
CREATE OR REPLACE FUNCTION "pm"."work_item_transition_record"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    from_category "pm"."WorkflowStateCategory" := NULL;
    import_id text := NULL;
    from_start date := NULL;
    from_due date := NULL;
    dates_only boolean := false;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        from_category := OLD."stateCategory";
        from_start := OLD."startDate";
        from_due := OLD."dueDate";
        dates_only :=
            (OLD."startDate" IS DISTINCT FROM NEW."startDate" OR OLD."dueDate" IS DISTINCT FROM NEW."dueDate")
            AND OLD."stateId" IS NOT DISTINCT FROM NEW."stateId"
            AND OLD."cycleId" IS NOT DISTINCT FROM NEW."cycleId"
            AND OLD."milestoneId" IS NOT DISTINCT FROM NEW."milestoneId"
            AND OLD."waitingOnUserId" IS NOT DISTINCT FROM NEW."waitingOnUserId"
            AND OLD."waitingOnFirmId" IS NOT DISTINCT FROM NEW."waitingOnFirmId"
            AND OLD."projectId" IS NOT DISTINCT FROM NEW."projectId"
            AND OLD."estimatePoints" IS NOT DISTINCT FROM NEW."estimatePoints"
            AND OLD."estimateMinutes" IS NOT DISTINCT FROM NEW."estimateMinutes"
            AND (OLD."deletedAt" IS NULL) = (NEW."deletedAt" IS NULL);
    ELSE
        import_id := NULLIF(current_setting('app.import_id', true), '');
    END IF;
    INSERT INTO "pm"."WorkItemTransition"
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId",
         "waitingOnUserId", "waitingOnFirmId", "estimatePoints", "estimateMinutes", "startDate", "fromStartDate", "dueDate", "fromDueDate",
         "datesRecorded", "datesOnly", "deleted", "at", "importId")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."waitingOnUserId", NEW."waitingOnFirmId", NEW."estimatePoints", NEW."estimateMinutes",
         NEW."startDate", from_start, NEW."dueDate", from_due,
         true, dates_only, NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC', import_id);
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

-- OR REPLACE, not DROP and CREATE: it holds off writes for a moment and no read.
CREATE OR REPLACE TRIGGER work_item_transition_update
    AFTER UPDATE OF "stateId", "cycleId", "milestoneId", "waitingOnUserId", "waitingOnFirmId", "projectId", "deletedAt", "estimatePoints", "estimateMinutes",
        "startDate", "dueDate" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."stateId" IS DISTINCT FROM NEW."stateId"
        OR OLD."cycleId" IS DISTINCT FROM NEW."cycleId"
        OR OLD."milestoneId" IS DISTINCT FROM NEW."milestoneId"
        OR OLD."waitingOnUserId" IS DISTINCT FROM NEW."waitingOnUserId"
        OR OLD."waitingOnFirmId" IS DISTINCT FROM NEW."waitingOnFirmId"
        OR OLD."projectId" IS DISTINCT FROM NEW."projectId"
        OR OLD."estimatePoints" IS DISTINCT FROM NEW."estimatePoints"
        OR OLD."estimateMinutes" IS DISTINCT FROM NEW."estimateMinutes"
        OR OLD."startDate" IS DISTINCT FROM NEW."startDate"
        OR OLD."dueDate" IS DISTINCT FROM NEW."dueDate"
        OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
    )
    EXECUTE FUNCTION "pm"."work_item_transition_record"();

COMMIT;
