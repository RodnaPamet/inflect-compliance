-- Islestone module A33b: records of checklists (module map; Islestone's migration
-- 20270114120300_checklist_records, its sub-phase 4.5b, same licensor; its ADR 0018
-- and owner decisions 466 to 472), in the `pm` schema.
--
-- Three tables: a record (one run of one checklist version in a project), a
-- check's result in it, and a section's sign-off. Not work items.
--
-- 1) Prisma's DDL.
-- 2) The CHECKs pairing a record's status with its stamps, and the pairings of a
--    result's and a sign-off's columns.
-- 3) The triggers. A completed or cancelled record never changes
--    (`checklist_record_frozen`), nor does a result of it or of a signed section
--    (`check_result_frozen`), a live result is on its record's version
--    (`check_result_on_record_version`) and a sign-off is given once, by its
--    named signer (`checklist_sign_off_one_way`). The move onto a newer version
--    has its marker (`app.checklist_record_move`, transaction-local, set by
--    `moveChecklistRecordToVersion` alone). Each admits the key rotations'
--    re-wrap of its table's encrypted column, a cascade (the project's purge) and
--    the purge of a deleted workspace (`"pm"."purging_deleted_workspace"`).
-- 4) Grants without DELETE: a record is cancelled, never deleted.
-- 5) Row-level security with the module-visibility policy.
--
-- Files as a result's evidence join with the attachments' own area (A31b), so
-- Islestone's evidence columns and their trigger are not here. The previous
-- release reads none of these tables. Each construct has a catalogue test
-- (tests/integration/pm-checklist-triggers.test.ts).

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."ChecklistRecordStatus" AS ENUM ('STARTED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "pm"."CheckResultValue" AS ENUM ('PASSED', 'FAILED', 'NOT_APPLICABLE');

-- CreateTable
CREATE TABLE "pm"."ChecklistRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "checklistId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "workItemId" TEXT,
    "name" TEXT,
    "status" "pm"."ChecklistRecordStatus" NOT NULL DEFAULT 'STARTED',
    "recipientListId" TEXT,
    "startedByUserId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedByUserId" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReasonText" TEXT,
    "contentHash" TEXT,
    "supersedesChecklistRecordId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."CheckResult" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "removedInVersionNumber" INTEGER,
    "value" "pm"."CheckResultValue" NOT NULL,
    "remark" TEXT,
    "workItemId" TEXT,
    "workItemOpenedHere" BOOLEAN NOT NULL DEFAULT false,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "CheckResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ChecklistSignOff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "signerUserId" TEXT,
    "signedByUserId" TEXT,
    "signedAt" TIMESTAMP(3),
    "resultsHash" TEXT,
    "supersededAt" TIMESTAMP(3),
    "carriedFromSignOffId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistSignOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_projectId_status_startedAt_idx" ON "pm"."ChecklistRecord"("tenantId", "projectId", "status", "startedAt");

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_checklistId_startedAt_idx" ON "pm"."ChecklistRecord"("tenantId", "checklistId", "startedAt");

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_workItemId_idx" ON "pm"."ChecklistRecord"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_status_completedAt_idx" ON "pm"."ChecklistRecord"("tenantId", "status", "completedAt");

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_versionId_idx" ON "pm"."ChecklistRecord"("tenantId", "versionId");

-- CreateIndex
CREATE INDEX "ChecklistRecord_tenantId_recipientListId_idx" ON "pm"."ChecklistRecord"("tenantId", "recipientListId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistRecord_id_tenantId_key" ON "pm"."ChecklistRecord"("id", "tenantId");

-- CreateIndex
CREATE INDEX "CheckResult_tenantId_recordId_idx" ON "pm"."CheckResult"("tenantId", "recordId");

-- CreateIndex
CREATE INDEX "CheckResult_tenantId_workItemId_idx" ON "pm"."CheckResult"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "CheckResult_tenantId_checkId_idx" ON "pm"."CheckResult"("tenantId", "checkId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckResult_id_tenantId_key" ON "pm"."CheckResult"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckResult_recordId_checkId_key" ON "pm"."CheckResult"("recordId", "checkId");

-- CreateIndex
CREATE INDEX "ChecklistSignOff_tenantId_recordId_idx" ON "pm"."ChecklistSignOff"("tenantId", "recordId");

-- CreateIndex
CREATE INDEX "ChecklistSignOff_tenantId_signerUserId_idx" ON "pm"."ChecklistSignOff"("tenantId", "signerUserId");

-- CreateIndex
CREATE INDEX "ChecklistSignOff_tenantId_sectionId_idx" ON "pm"."ChecklistSignOff"("tenantId", "sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSignOff_recordId_sectionId_key" ON "pm"."ChecklistSignOff"("recordId", "sectionId");

-- AddForeignKey
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_versionId_checklistId_tenantId_fkey" FOREIGN KEY ("versionId", "checklistId", "tenantId") REFERENCES "pm"."ChecklistVersion"("id", "checklistId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_recordId_tenantId_fkey" FOREIGN KEY ("recordId", "tenantId") REFERENCES "pm"."ChecklistRecord"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_checkId_versionId_tenantId_fkey" FOREIGN KEY ("checkId", "versionId", "tenantId") REFERENCES "pm"."ChecklistCheck"("id", "versionId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_recordId_tenantId_fkey" FOREIGN KEY ("recordId", "tenantId") REFERENCES "pm"."ChecklistRecord"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_sectionId_versionId_tenantId_fkey" FOREIGN KEY ("sectionId", "versionId", "tenantId") REFERENCES "pm"."ChecklistSection"("id", "versionId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ─── 2) Pairings ──────────────────────────────────────────────────

ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_name_length"
    CHECK ("name" IS NULL OR char_length("name") BETWEEN 1 AND 200);
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_version_positive"
    CHECK ("version" >= 1);
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_content_hash_shape"
    CHECK ("contentHash" IS NULL OR "contentHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_cancel_reason_ciphertext"
    CHECK ("cancelReasonText" IS NULL OR "cancelReasonText" ~ '^v[0-9]+:');
-- Each status with its stamps, and nothing of another's.
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_status_stamps" CHECK (
    ("status" = 'STARTED'
        AND "completedAt" IS NULL AND "completedByUserId" IS NULL AND "contentHash" IS NULL
        AND "cancelledAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelReasonText" IS NULL)
    OR ("status" = 'COMPLETED'
        AND "completedAt" IS NOT NULL AND "completedByUserId" IS NOT NULL AND "contentHash" IS NOT NULL
        AND "cancelledAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelReasonText" IS NULL)
    OR ("status" = 'CANCELLED'
        AND "cancelledAt" IS NOT NULL AND "cancelledByUserId" IS NOT NULL
        AND "completedAt" IS NULL AND "completedByUserId" IS NULL AND "contentHash" IS NULL)
);
ALTER TABLE "pm"."ChecklistRecord" ADD CONSTRAINT "ChecklistRecord_not_its_own_correction"
    CHECK ("supersedesChecklistRecordId" IS NULL OR "supersedesChecklistRecordId" <> "id");

ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_version_positive"
    CHECK ("version" >= 1);
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_removed_in_version"
    CHECK ("removedInVersionNumber" IS NULL OR "removedInVersionNumber" >= 2);
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_opened_here_needs_item"
    CHECK (NOT "workItemOpenedHere" OR "workItemId" IS NOT NULL);
ALTER TABLE "pm"."CheckResult" ADD CONSTRAINT "CheckResult_remark_ciphertext"
    CHECK ("remark" IS NULL OR "remark" ~ '^v[0-9]+:');

-- Signed whole or not at all; a carried row copies a signed one.
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_signed_whole" CHECK (
    ("signedAt" IS NULL AND "signedByUserId" IS NULL AND "resultsHash" IS NULL)
    OR ("signedAt" IS NOT NULL AND "signedByUserId" IS NOT NULL AND "resultsHash" IS NOT NULL)
);
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_results_hash_shape"
    CHECK ("resultsHash" IS NULL OR "resultsHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "pm"."ChecklistSignOff" ADD CONSTRAINT "ChecklistSignOff_carried_is_signed"
    CHECK ("carriedFromSignOffId" IS NULL OR "signedAt" IS NOT NULL);

-- ─── 3) The triggers ──────────────────────────────────────────────

-- Whether this transaction is the move of this record (Islestone's decision 468):
-- `moveChecklistRecordToVersion` sets the marker transaction-local. A backstop
-- against the code's own mistakes, not a wall against SQL the app does not run.
CREATE OR REPLACE FUNCTION "pm"."checklist_record_moving"(record_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT COALESCE(NULLIF(current_setting('app.checklist_record_move', true), '') = record_id, false);
$$;

CREATE OR REPLACE FUNCTION "pm"."checklist_record_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF OLD."status" <> 'STARTED' THEN
        -- The key rotations' re-wrap: one ciphertext for another, nothing else.
        IF NEW."cancelReasonText" IS DISTINCT FROM OLD."cancelReasonText"
           AND OLD."cancelReasonText" ~ '^v[0-9]+:' AND NEW."cancelReasonText" ~ '^v[0-9]+:'
           AND (to_jsonb(NEW) - 'cancelReasonText') = (to_jsonb(OLD) - 'cancelReasonText') THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'RECORD_FROZEN: a completed or cancelled record is never changed'
            USING ERRCODE = 'check_violation';
    END IF;

    IF (NEW."id", NEW."tenantId", NEW."projectId", NEW."checklistId", NEW."workItemId", NEW."startedByUserId", NEW."startedAt")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."projectId", OLD."checklistId", OLD."workItemId", OLD."startedByUserId", OLD."startedAt") THEN
        RAISE EXCEPTION 'RECORD_IDENTITY: a record keeps its project, checklist, item and start'
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."versionId" IS DISTINCT FROM OLD."versionId" AND NOT "pm"."checklist_record_moving"(OLD."id") THEN
        RAISE EXCEPTION 'RECORD_VERSION: only the move changes a record''s version'
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."status" = 'COMPLETED' THEN
        -- Zero is never complete: every check of the version has a live
        -- result, and every section that needs a sign-off has a live, signed one.
        IF NOT EXISTS (SELECT 1 FROM "pm"."ChecklistCheck" c WHERE c."versionId" = NEW."versionId")
           OR EXISTS (
               SELECT 1 FROM "pm"."ChecklistCheck" c
               WHERE c."versionId" = NEW."versionId"
                 AND NOT EXISTS (
                     SELECT 1 FROM "pm"."CheckResult" r
                     WHERE r."recordId" = NEW."id" AND r."checkId" = c."id" AND r."removedInVersionNumber" IS NULL
                 )
           ) THEN
            RAISE EXCEPTION 'CHECKS_WITHOUT_RESULT: a record completes only when every check has a result'
                USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (
               SELECT 1 FROM "pm"."ChecklistSection" s
               WHERE s."versionId" = NEW."versionId" AND s."signOffRequired"
                 AND NOT EXISTS (
                     SELECT 1 FROM "pm"."ChecklistSignOff" o
                     WHERE o."recordId" = NEW."id" AND o."sectionId" = s."id"
                       AND o."supersededAt" IS NULL AND o."signedAt" IS NOT NULL
                 )
           )
           OR EXISTS (
               SELECT 1 FROM "pm"."ChecklistSignOff" o
               WHERE o."recordId" = NEW."id" AND o."supersededAt" IS NULL AND o."signedAt" IS NULL
           ) THEN
            RAISE EXCEPTION 'SIGN_OFF_MISSING: a record completes only when every sign-off is signed'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER checklist_record_frozen
    BEFORE UPDATE ON "pm"."ChecklistRecord"
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_record_frozen"();

CREATE OR REPLACE FUNCTION "pm"."check_result_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    w_status "pm"."ChecklistRecordStatus";
    section_id text;
    section_position int;
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- A cascade (the record's project purged) and the purge of a deleted workspace pass.
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'A check result is never deleted'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        -- The key rotations' re-wrap of the remark, on any record.
        IF NEW."remark" IS DISTINCT FROM OLD."remark"
           AND OLD."remark" ~ '^v[0-9]+:' AND NEW."remark" ~ '^v[0-9]+:'
           AND (to_jsonb(NEW) - 'remark') = (to_jsonb(OLD) - 'remark') THEN
            RETURN NEW;
        END IF;
        IF OLD."removedInVersionNumber" IS NOT NULL THEN
            RAISE EXCEPTION 'RESULT_REMOVED: a result a move removed is never changed'
                USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW."id", NEW."tenantId", NEW."recordId") IS DISTINCT FROM (OLD."id", OLD."tenantId", OLD."recordId") THEN
            RAISE EXCEPTION 'A check result keeps its record'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    SELECT w."status" INTO w_status FROM "pm"."ChecklistRecord" w WHERE w."id" = NEW."recordId";
    IF w_status IS DISTINCT FROM 'STARTED' THEN
        RAISE EXCEPTION 'RECORD_FROZEN: results are recorded only on a started record'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'UPDATE'
       AND (NEW."versionId", NEW."checkId", NEW."removedInVersionNumber")
           IS DISTINCT FROM (OLD."versionId", OLD."checkId", OLD."removedInVersionNumber") THEN
        -- The move: a carried result repointed, or a removed one marked, and
        -- nothing of what it says changed.
        IF NOT "pm"."checklist_record_moving"(OLD."recordId") THEN
            RAISE EXCEPTION 'RESULT_VERSION: only the move repoints or removes a result'
                USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW."value", NEW."remark", NEW."workItemId", NEW."workItemOpenedHere", NEW."recordedByUserId", NEW."recordedAt")
           IS DISTINCT FROM
           (OLD."value", OLD."remark", OLD."workItemId", OLD."workItemOpenedHere", OLD."recordedByUserId", OLD."recordedAt") THEN
            RAISE EXCEPTION 'RESULT_VERSION: a move changes no result''s content'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' AND NEW."removedInVersionNumber" IS NOT NULL THEN
        RAISE EXCEPTION 'RESULT_REMOVED: a result is never recorded as removed'
            USING ERRCODE = 'check_violation';
    END IF;

    SELECT c."sectionId", s."position" INTO section_id, section_position
    FROM "pm"."ChecklistCheck" c
    JOIN "pm"."ChecklistSection" s ON s."id" = c."sectionId"
    WHERE c."id" = NEW."checkId" AND c."versionId" = NEW."versionId";

    IF EXISTS (
        SELECT 1 FROM "pm"."ChecklistSignOff" o
        WHERE o."recordId" = NEW."recordId" AND o."sectionId" = section_id
          AND o."supersededAt" IS NULL AND o."signedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'SECTION_SIGNED: a signed section''s results are never changed'
            USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "pm"."ChecklistSignOff" o
        JOIN "pm"."ChecklistSection" s ON s."id" = o."sectionId"
        WHERE o."recordId" = NEW."recordId"
          AND o."supersededAt" IS NULL AND o."signedAt" IS NULL
          AND s."position" < section_position
    ) THEN
        RAISE EXCEPTION 'SECTION_NOT_OPEN: the section waits for a sign-off before it'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER check_result_frozen
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."CheckResult"
    FOR EACH ROW EXECUTE FUNCTION "pm"."check_result_frozen"();

-- A live result is on its record's current version; a removed one stays
-- on the version the move left.
CREATE OR REPLACE FUNCTION "pm"."check_result_on_record_version"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NEW."removedInVersionNumber" IS NULL AND NOT EXISTS (
        SELECT 1 FROM "pm"."ChecklistRecord" w
        WHERE w."id" = NEW."recordId" AND w."versionId" = NEW."versionId"
    ) THEN
        RAISE EXCEPTION 'RESULT_VERSION: a result is recorded on its record''s version'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER check_result_on_record_version
    BEFORE INSERT OR UPDATE OF "versionId", "checkId", "recordId", "removedInVersionNumber" ON "pm"."CheckResult"
    FOR EACH ROW EXECUTE FUNCTION "pm"."check_result_on_record_version"();

CREATE OR REPLACE FUNCTION "pm"."checklist_sign_off_one_way"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    w_status "pm"."ChecklistRecordStatus";
    w_version text;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'A sign-off is never deleted'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        -- The signer's account deleted: the key clears the name, on any row.
        IF pg_trigger_depth() > 1
           AND NEW."signerUserId" IS NULL
           AND (to_jsonb(NEW) - 'signerUserId') = (to_jsonb(OLD) - 'signerUserId') THEN
            RETURN NEW;
        END IF;
        IF OLD."supersededAt" IS NOT NULL THEN
            RAISE EXCEPTION 'SIGN_OFF_SUPERSEDED: a superseded sign-off is history'
                USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW."id", NEW."tenantId", NEW."recordId", NEW."versionId", NEW."sectionId", NEW."carriedFromSignOffId", NEW."createdAt")
           IS DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."recordId", OLD."versionId", OLD."sectionId", OLD."carriedFromSignOffId", OLD."createdAt") THEN
            RAISE EXCEPTION 'A sign-off keeps its record and section'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    SELECT w."status", w."versionId" INTO w_status, w_version FROM "pm"."ChecklistRecord" w WHERE w."id" = NEW."recordId";
    IF w_status IS DISTINCT FROM 'STARTED' THEN
        RAISE EXCEPTION 'RECORD_FROZEN: sign-offs change only on a started record'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."supersededAt" IS NOT NULL OR NEW."versionId" IS DISTINCT FROM w_version THEN
            RAISE EXCEPTION 'A sign-off is made live, on its record''s version'
                USING ERRCODE = 'check_violation';
        END IF;
        -- Only a move makes a row already signed: the copy of a carried sign-off.
        IF (NEW."signedAt" IS NOT NULL OR NEW."carriedFromSignOffId" IS NOT NULL)
           AND NOT ("pm"."checklist_record_moving"(NEW."recordId") AND NEW."carriedFromSignOffId" IS NOT NULL AND NEW."signedAt" IS NOT NULL) THEN
            RAISE EXCEPTION 'SIGN_OFF_ONE_WAY: a sign-off is signed by its signer, or carried by a move'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."supersededAt" IS NOT NULL THEN
        -- Set once, by a move, and nothing else with it.
        IF NOT "pm"."checklist_record_moving"(OLD."recordId")
           OR (to_jsonb(NEW) - 'supersededAt') <> (to_jsonb(OLD) - 'supersededAt') THEN
            RAISE EXCEPTION 'SIGN_OFF_ONE_WAY: only the move supersedes a sign-off'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."signedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'SIGN_OFF_ONE_WAY: a signed sign-off is never changed'
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."signedAt" IS NOT NULL THEN
        IF NEW."signerUserId" IS NULL
           OR NEW."signerUserId" IS DISTINCT FROM OLD."signerUserId"
           OR NEW."signedByUserId" IS DISTINCT FROM NEW."signerUserId" THEN
            RAISE EXCEPTION 'SIGN_OFF_ONE_WAY: a section is signed by its named signer'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER checklist_sign_off_one_way
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."ChecklistSignOff"
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_sign_off_one_way"();

-- ─── 4) Grants ────────────────────────────────────────────────────
-- No DELETE on any of them: the REVOKE is explicit because the schema's default
-- privileges grant it on every new table.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."ChecklistRecord" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ChecklistRecord" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."CheckResult" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."CheckResult" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."ChecklistSignOff" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ChecklistSignOff" FROM app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ChecklistRecord', 'CheckResult', 'ChecklistSignOff']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
