-- Islestone module A39a: the importer framework (module map; Islestone's
-- migrations `20270126120200_imports` and `20270130120000_imported_entity_text_indexes`,
-- its sub-phase 5.5a, same licensor; its ADR 0021 and owner decisions 719 to
-- 743), in the `pm` schema.
--
-- 1) Prisma's DDL: five enums, WorkImport (one import: its scope, mapping,
--    counts and cursor, never deleted), ImportStagedEntity (the dry run's
--    encrypted staged copy, purged 30 days after the import ends), ImportedEntity
--    (one source thing written once, unique by source), ImportPersonMatch, and
--    WorkItemTransition.importId.
-- 2) What Prisma cannot declare: the CHECKs, one import in progress per workspace
--    (decision 740), and both import bells told in the bell alone (decision 734).
-- 3) The transition record's arrival row (decision 730): the trigger copies a
--    transaction's `app.import_id` onto an INSERT row, and the two partial
--    indexes leave such rows out of completions and creations.
-- 4) Grants and row-level security with the module-visibility policy.
--
-- The previous release reads none of these tables, and the trigger's new column
-- is NULL whenever no import sets `app.import_id`. Each construct has a
-- catalogue test (tests/integration/pm-import-csv.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."ImportSourceKind" AS ENUM ('JIRA', 'LINEAR', 'CSV');

-- CreateEnum
CREATE TYPE "pm"."WorkImportStatus" AS ENUM ('MAPPING', 'CHECKING', 'CHECKED', 'IMPORTING', 'STOPPED', 'FAILED', 'COMPLETED', 'UNDOING', 'UNDONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "pm"."ImportEntityKind" AS ENUM ('PROJECT', 'WORKFLOW_STATE', 'WORK_ITEM_TYPE', 'LABEL', 'CYCLE', 'MILESTONE', 'CUSTOM_FIELD', 'WORK_ITEM', 'COMMENT', 'RELATION', 'WATCHER', 'ATTACHMENT');

-- CreateEnum
CREATE TYPE "pm"."ImportEntityOutcome" AS ENUM ('CREATED', 'UPDATED', 'RESTORED', 'UNCHANGED', 'KEPT_EDITED', 'SKIPPED', 'REFUSED', 'FAILED');

-- CreateEnum
CREATE TYPE "pm"."ImportPersonMatchBasis" AS ENUM ('EMAIL', 'CHOSEN', 'NOBODY');

-- AlterTable
ALTER TABLE "pm"."WorkItemTransition" ADD COLUMN "importId" TEXT;

-- CreateTable
CREATE TABLE "pm"."WorkImport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sourceKind" "pm"."ImportSourceKind" NOT NULL,
    "status" "pm"."WorkImportStatus" NOT NULL DEFAULT 'MAPPING',
    "sourceWorkspaceId" TEXT NOT NULL,
    "scopeEncrypted" TEXT NOT NULL,
    "mappingEncrypted" TEXT,
    "csvFileId" TEXT,
    "dryRunCountsJson" JSONB,
    "outcomeCountsJson" JSONB,
    "cursorJson" JSONB,
    "stagedCount" INTEGER NOT NULL DEFAULT 0,
    "failureCode" TEXT,
    "startedByUserId" TEXT NOT NULL,
    "actingUserId" TEXT NOT NULL,
    "stoppedByUserId" TEXT,
    "checkedAt" TIMESTAMP(3),
    "importStartedAt" TIMESTAMP(3),
    "progressedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "undoneByUserId" TEXT,
    "deletionId" TEXT,
    "stagedPurgedAt" TIMESTAMP(3),
    "previousImportId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ImportStagedEntity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workImportId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "entityKind" "pm"."ImportEntityKind" NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "payloadEncrypted" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "outcome" "pm"."ImportEntityOutcome",
    "outcomeCode" TEXT,

    CONSTRAINT "ImportStagedEntity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ImportedEntity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sourceKind" "pm"."ImportSourceKind" NOT NULL,
    "sourceWorkspaceId" TEXT NOT NULL,
    "entityKind" "pm"."ImportEntityKind" NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "sourceKey" TEXT,
    "recordId" TEXT NOT NULL,
    "firstImportId" TEXT NOT NULL,
    "lastImportId" TEXT NOT NULL,
    "importedVersion" INTEGER,
    "contentHash" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportedEntity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ImportPersonMatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workImportId" TEXT NOT NULL,
    "sourceUserId" TEXT NOT NULL,
    "displayNameEncrypted" TEXT NOT NULL,
    "basis" "pm"."ImportPersonMatchBasis" NOT NULL,
    "matchedUserId" TEXT,
    "decidedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportPersonMatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkImport_tenantId_createdAt_idx" ON "pm"."WorkImport"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkImport_id_tenantId_key" ON "pm"."WorkImport"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportStagedEntity_tenantId_workImportId_ordinal_key" ON "pm"."ImportStagedEntity"("tenantId", "workImportId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "ImportStagedEntity_tenantId_workImportId_entityKind_sourceE_key" ON "pm"."ImportStagedEntity"("tenantId", "workImportId", "entityKind", "sourceEntityId");

-- CreateIndex
CREATE INDEX "ImportedEntity_tenantId_sourceWorkspaceId_sourceEntityId_idx" ON "pm"."ImportedEntity"("tenantId", "sourceWorkspaceId", "sourceEntityId");

-- CreateIndex
CREATE INDEX "ImportedEntity_tenantId_firstImportId_id_idx" ON "pm"."ImportedEntity"("tenantId", "firstImportId", "id");

-- CreateIndex
CREATE INDEX "ImportedEntity_tenantId_sourceKey_idx" ON "pm"."ImportedEntity"("tenantId", "sourceKey");

-- CreateIndex
CREATE UNIQUE INDEX "ImportedEntity_tenantId_sourceKind_sourceWorkspaceId_entity_key" ON "pm"."ImportedEntity"("tenantId", "sourceKind", "sourceWorkspaceId", "entityKind", "sourceEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportPersonMatch_tenantId_workImportId_sourceUserId_key" ON "pm"."ImportPersonMatch"("tenantId", "workImportId", "sourceUserId");

-- AddForeignKey
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportStagedEntity" ADD CONSTRAINT "ImportStagedEntity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportStagedEntity" ADD CONSTRAINT "ImportStagedEntity_workImportId_tenantId_fkey" FOREIGN KEY ("workImportId", "tenantId") REFERENCES "pm"."WorkImport"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportedEntity" ADD CONSTRAINT "ImportedEntity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportPersonMatch" ADD CONSTRAINT "ImportPersonMatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportPersonMatch" ADD CONSTRAINT "ImportPersonMatch_workImportId_tenantId_fkey" FOREIGN KEY ("workImportId", "tenantId") REFERENCES "pm"."WorkImport"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- An import's scope and mapping are ciphertext; its counts and cursor are
-- objects of numbers, codes and ids (never a source value); a failure carries
-- its code exactly while FAILED; a completed import has its time.
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_encrypted"
    CHECK ("scopeEncrypted" ~ '^v[12]:' AND ("mappingEncrypted" IS NULL OR "mappingEncrypted" ~ '^v[12]:'));
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_json_objects"
    CHECK (("dryRunCountsJson" IS NULL OR jsonb_typeof("dryRunCountsJson") = 'object')
        AND ("outcomeCountsJson" IS NULL OR jsonb_typeof("outcomeCountsJson") = 'object')
        AND ("cursorJson" IS NULL OR jsonb_typeof("cursorJson") = 'object'));
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_failure_code"
    CHECK (("status" = 'FAILED') = ("failureCode" IS NOT NULL)
        AND ("failureCode" IS NULL OR "failureCode" ~ '^[A-Z][A-Z0-9_]{1,63}$'));
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_completed_time"
    CHECK ("status" NOT IN ('COMPLETED', 'UNDOING', 'UNDONE') OR "completedAt" IS NOT NULL);
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_csv_file"
    CHECK ("csvFileId" IS NULL OR "csvFileId" ~ '^[a-z0-9]{20,40}$');
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_staged_count"
    CHECK ("stagedCount" BETWEEN 0 AND 1000000);
-- Decision 740: one import of a workspace checks, imports or is undone at a time.
CREATE UNIQUE INDEX "WorkImport_one_in_progress" ON "pm"."WorkImport"("tenantId")
    WHERE "status" IN ('CHECKING', 'IMPORTING', 'UNDOING');

-- A staged row's payload is ciphertext and its hash a SHA-256.
ALTER TABLE "pm"."ImportStagedEntity" ADD CONSTRAINT "ImportStagedEntity_shape"
    CHECK ("ordinal" >= 0 AND "payloadEncrypted" ~ '^v[12]:' AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND ("outcomeCode" IS NULL OR "outcomeCode" ~ '^[A-Z][A-Z0-9_]{1,63}$'));

ALTER TABLE "pm"."ImportedEntity" ADD CONSTRAINT "ImportedEntity_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{64}$' AND char_length("sourceEntityId") BETWEEN 1 AND 512
        AND ("sourceKey" IS NULL OR char_length("sourceKey") <= 64)
        AND ("importedVersion" IS NULL OR "importedVersion" >= 1));

-- Nobody names no member; a match by address or by choice names one.
ALTER TABLE "pm"."ImportPersonMatch" ADD CONSTRAINT "ImportPersonMatch_basis"
    CHECK (("basis" = 'NOBODY') = ("matchedUserId" IS NULL) AND "displayNameEncrypted" ~ '^v[12]:');

-- Both import bells are bell only. No stored row can fail it: the preferences
-- page has offered no choice for the two types until now.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT', 'PM_WEBHOOK_HELD', 'PM_IMPORT_COMPLETED', 'PM_IMPORT_FAILED') OR "emailDelivery" = 'OFF');

-- ─── 3) The arrival row ───────────────────────────────────────────
--
-- The function of A19a (20261225100000_pm_estimates) with one column added: on
-- an INSERT, the transaction's `app.import_id` (the import's chunk sets it with
-- `set_config(…, true)`), NULL when unset or empty; never on an update, so a
-- change made after the import is recorded as any change is.
CREATE OR REPLACE FUNCTION "pm"."work_item_transition_record"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    from_category "pm"."WorkflowStateCategory" := NULL;
    import_id text := NULL;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        from_category := OLD."stateCategory";
    ELSE
        import_id := NULLIF(current_setting('app.import_id', true), '');
    END IF;
    INSERT INTO "pm"."WorkItemTransition"
        ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "fromStateCategory", "cycleId", "milestoneId",
         "waitingOnUserId", "estimatePoints", "estimateMinutes", "deleted", "at", "importId")
    VALUES
        (NEW."tenantId", NEW."id", NEW."projectId", NEW."teamId", NEW."stateId", NEW."stateCategory", from_category,
         NEW."cycleId", NEW."milestoneId", NEW."waitingOnUserId", NEW."estimatePoints", NEW."estimateMinutes",
         NEW."deletedAt" IS NOT NULL, clock_timestamp() AT TIME ZONE 'UTC', import_id);
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "pm"."work_item_transition_record"() FROM PUBLIC;

-- Completions and creations leave the arrival rows out: an imported item is
-- never created, started or completed by its arrival. Every reader spells the
-- predicates exactly (`WorkItemTransitionRepository`).
DROP INDEX "pm"."WorkItemTransition_completions";
CREATE INDEX "WorkItemTransition_completions" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at")
    WHERE "stateCategory" = 'DONE' AND "fromStateCategory" IS DISTINCT FROM 'DONE' AND "importId" IS NULL;
DROP INDEX "pm"."WorkItemTransition_creations";
CREATE INDEX "WorkItemTransition_creations" ON "pm"."WorkItemTransition"("tenantId", "projectId", "at")
    WHERE "fromStateCategory" IS NULL AND "importId" IS NULL;

-- ─── 4) Grants and row-level security ─────────────────────────────
--
-- No DELETE on an import or an imported entity: an import is history, and an
-- imported entity is what keeps a source thing from being written twice. Staged
-- rows are purged; person matches are replaced when the file is read again.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."WorkImport", "pm"."ImportedEntity" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."WorkImport", "pm"."ImportedEntity" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ImportStagedEntity", "pm"."ImportPersonMatch" TO app_user;
        REVOKE TRUNCATE ON "pm"."ImportStagedEntity", "pm"."ImportPersonMatch" FROM app_user;
    END IF;
END
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkImport', 'ImportStagedEntity', 'ImportedEntity', 'ImportPersonMatch']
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
