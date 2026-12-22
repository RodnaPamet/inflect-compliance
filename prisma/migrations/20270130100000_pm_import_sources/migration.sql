-- Islestone module A39d: connected import sources and imported changes (module
-- map; the parts of Islestone's migrations `20270126120200_imports` and
-- `20270130110000_import_source_refused` that A39a left for Jira, its sub-phases
-- 5.5a and 5.5b, same licensor; its owner decisions 720 to 722 and 730), in the
-- `pm` schema.
--
-- 1) Prisma's DDL: ImportSource (a connected Jira Cloud site and its encrypted
--    credential), WorkImport.importSourceId, and ImportedChange (one change the
--    source recorded on an item before it was imported).
-- 2) What Prisma cannot declare: the CHECKs (a live source holds a credential, a
--    removed one never does), one live source per site, and an imported change
--    that is written once.
-- 3) Grants and row-level security with the module-visibility policy.
--
-- The previous release reads neither table and never writes the new column. Each
-- construct has a test (tests/integration/pm-import-sources.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."WorkImport" ADD COLUMN "importSourceId" TEXT;

-- CreateTable
CREATE TABLE "pm"."ImportSource" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "pm"."ImportSourceKind" NOT NULL,
    "sourceHost" TEXT NOT NULL,
    "sourceWorkspaceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "credentialEncrypted" TEXT,
    "credentialHint" TEXT,
    "connectedByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "refusedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ImportedChange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "workImportId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "changeEncrypted" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportedChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImportSource_tenantId_createdAt_idx" ON "pm"."ImportSource"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ImportSource_id_tenantId_key" ON "pm"."ImportSource"("id", "tenantId");

-- CreateIndex
-- What a row here came from: an item's source, and an attachment's (the file check rings nobody for an imported one).
CREATE INDEX "ImportedEntity_tenantId_recordId_idx" ON "pm"."ImportedEntity"("tenantId", "recordId");

CREATE INDEX "ImportedChange_tenantId_workItemId_occurredAt_id_idx" ON "pm"."ImportedChange"("tenantId", "workItemId", "occurredAt", "id");

-- AddForeignKey
ALTER TABLE "pm"."ImportSource" ADD CONSTRAINT "ImportSource_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_importSourceId_tenantId_fkey" FOREIGN KEY ("importSourceId", "tenantId") REFERENCES "pm"."ImportSource"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ImportedChange" ADD CONSTRAINT "ImportedChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ImportedChange" ADD CONSTRAINT "ImportedChange_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A source's credential is ciphertext while the source is live, and gone with
-- its hint and the person's id once it is removed (decision 722).
ALTER TABLE "pm"."ImportSource" ADD CONSTRAINT "ImportSource_label_length"
    CHECK (char_length("label") BETWEEN 1 AND 100);
ALTER TABLE "pm"."ImportSource" ADD CONSTRAINT "ImportSource_credential_live"
    CHECK (("removedAt" IS NULL) = ("credentialEncrypted" IS NOT NULL)
        AND ("credentialEncrypted" IS NULL OR "credentialEncrypted" ~ '^v[12]:')
        AND ("removedAt" IS NULL OR ("credentialHint" IS NULL AND "connectedByUserId" IS NULL)));
-- One live source per site: connecting a site again replaces its credential.
CREATE UNIQUE INDEX "ImportSource_one_live_per_source" ON "pm"."ImportSource"("tenantId", "kind", "sourceWorkspaceId")
    WHERE "removedAt" IS NULL;

-- An import names a source exactly when it reads one: a CSV file is its own. No
-- stored row can fail it, as only CSV imports exist until now.
ALTER TABLE "pm"."WorkImport" ADD CONSTRAINT "WorkImport_source"
    CHECK (("sourceKind" = 'CSV') = ("importSourceId" IS NULL));

ALTER TABLE "pm"."ImportedChange" ADD CONSTRAINT "ImportedChange_shape"
    CHECK ("changeEncrypted" ~ '^v[12]:' AND "ordinal" >= 0);

-- An imported change is the source's history: never changed, for any writer, but
-- by the key rotations' re-wrap (one ciphertext for another, every other column
-- unchanged). It is deleted only with its item or its workspace.
CREATE OR REPLACE FUNCTION "pm"."imported_change_write_once"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'IMPORTED_CHANGE_KEPT: an imported change is kept as long as its item' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."changeEncrypted" IS DISTINCT FROM OLD."changeEncrypted"
       AND OLD."changeEncrypted" ~ '^v[0-9]+:' AND NEW."changeEncrypted" ~ '^v[0-9]+:'
       AND (NEW."id", NEW."tenantId", NEW."workItemId", NEW."workImportId", NEW."occurredAt", NEW."ordinal", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."workItemId", OLD."workImportId", OLD."occurredAt", OLD."ordinal", OLD."createdAt") THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'IMPORTED_CHANGE_FIXED: an imported change is never changed' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "imported_change_write_once"
    BEFORE UPDATE OR DELETE ON "pm"."ImportedChange"
    FOR EACH ROW EXECUTE FUNCTION "pm"."imported_change_write_once"();

-- ─── 3) Grants and row-level security ─────────────────────────────
--
-- No DELETE on a source (removal destroys its credential and keeps the row for
-- the imports that name it); on an imported change only the re-wrap's column.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."ImportSource" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ImportSource" FROM app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON "pm"."ImportedChange" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ("changeEncrypted") ON "pm"."ImportedChange" TO app_user;
    END IF;
END
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ImportSource', 'ImportedChange']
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
