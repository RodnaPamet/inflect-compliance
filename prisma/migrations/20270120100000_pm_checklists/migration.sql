-- Islestone module A33a: checklists and their versions (module map; Islestone's
-- migration 20270112120000_checklists, its sub-phase 4.5a, same licensor; its
-- ADR 0018 and owner decisions 466 to 468), in the `pm` schema.
--
-- 1) Prisma's DDL: `Checklist` (the workspace's, `projectId` NULL, or one
--    project's) and its three version tables, `ChecklistVersion`,
--    `ChecklistSection` and `ChecklistCheck`. A save writes a whole new version.
-- 2) What Prisma cannot declare: one name per scope (two partial uniques,
--    archived checklists included), the lengths, the limits (at most 30 sections
--    and 300 checks a version, by the positions' ranges and their uniques), the
--    hashes' shape and the pairings.
-- 3) `checklist_version_frozen`: no version row is ever changed. Every UPDATE is
--    refused but the key rotations' re-wrap of the one encrypted column, every
--    other column unchanged; a DELETE passes only inside a cascade (the
--    project's purge) or in the purge of a deleted workspace
--    (`"pm"."purging_deleted_workspace"`), as for A13a's tables.
-- 4) `checklist_version_not_empty`: a deferred constraint trigger. Zero is never
--    complete: when the transaction that wrote a version commits, the version
--    holds at least one check and each of its sections does.
-- 5) Grants without DELETE: a checklist is archived and restored, never deleted.
-- 6) Row-level security with the module-visibility policy.
--
-- The previous release reads none of these tables. Each construct has a
-- catalogue test (tests/integration/pm-checklists.test.ts).

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────

-- CreateTable
CREATE TABLE "pm"."Checklist" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "currentVersionNumber" INTEGER NOT NULL DEFAULT 1,
    "recipientListId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archivedByUserId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Checklist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ChecklistVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "checklistId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "contentHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChecklistVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ChecklistSection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "signOffRequired" BOOLEAN NOT NULL DEFAULT false,
    "defaultSignerUserId" TEXT,
    "contentHash" TEXT NOT NULL,

    CONSTRAINT "ChecklistSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."ChecklistCheck" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "checkKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "guidanceText" TEXT,
    "evidenceRequired" BOOLEAN NOT NULL DEFAULT false,
    "failNeedsWorkItem" BOOLEAN NOT NULL DEFAULT false,
    "notApplicableAllowed" BOOLEAN NOT NULL DEFAULT true,
    "workItemTypeId" TEXT,

    CONSTRAINT "ChecklistCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Checklist_tenantId_projectId_name_idx" ON "pm"."Checklist"("tenantId", "projectId", "name");

-- CreateIndex
CREATE INDEX "Checklist_tenantId_recipientListId_idx" ON "pm"."Checklist"("tenantId", "recipientListId");

-- CreateIndex
CREATE UNIQUE INDEX "Checklist_id_tenantId_key" ON "pm"."Checklist"("id", "tenantId");

-- CreateIndex
CREATE INDEX "ChecklistVersion_tenantId_checklistId_number_idx" ON "pm"."ChecklistVersion"("tenantId", "checklistId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistVersion_id_tenantId_key" ON "pm"."ChecklistVersion"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistVersion_id_checklistId_tenantId_key" ON "pm"."ChecklistVersion"("id", "checklistId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistVersion_checklistId_number_key" ON "pm"."ChecklistVersion"("checklistId", "number");

-- CreateIndex
CREATE INDEX "ChecklistSection_tenantId_versionId_position_idx" ON "pm"."ChecklistSection"("tenantId", "versionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSection_id_versionId_tenantId_key" ON "pm"."ChecklistSection"("id", "versionId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSection_versionId_sectionKey_key" ON "pm"."ChecklistSection"("versionId", "sectionKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSection_versionId_position_key" ON "pm"."ChecklistSection"("versionId", "position");

-- CreateIndex
CREATE INDEX "ChecklistCheck_tenantId_versionId_position_idx" ON "pm"."ChecklistCheck"("tenantId", "versionId", "position");

-- CreateIndex
CREATE INDEX "ChecklistCheck_tenantId_sectionId_idx" ON "pm"."ChecklistCheck"("tenantId", "sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistCheck_id_versionId_tenantId_key" ON "pm"."ChecklistCheck"("id", "versionId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistCheck_versionId_checkKey_key" ON "pm"."ChecklistCheck"("versionId", "checkKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistCheck_versionId_position_key" ON "pm"."ChecklistCheck"("versionId", "position");

-- AddForeignKey
ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistVersion" ADD CONSTRAINT "ChecklistVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistVersion" ADD CONSTRAINT "ChecklistVersion_checklistId_tenantId_fkey" FOREIGN KEY ("checklistId", "tenantId") REFERENCES "pm"."Checklist"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_versionId_tenantId_fkey" FOREIGN KEY ("versionId", "tenantId") REFERENCES "pm"."ChecklistVersion"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistCheck" ADD CONSTRAINT "ChecklistCheck_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ChecklistCheck" ADD CONSTRAINT "ChecklistCheck_sectionId_versionId_tenantId_fkey" FOREIGN KEY ("sectionId", "versionId", "tenantId") REFERENCES "pm"."ChecklistSection"("id", "versionId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── 2) Names, lengths, limits, pairings ──────────────────────────

CREATE UNIQUE INDEX "Checklist_workspace_name"
    ON "pm"."Checklist" ("tenantId", "name") WHERE "projectId" IS NULL;
CREATE UNIQUE INDEX "Checklist_project_name"
    ON "pm"."Checklist" ("tenantId", "projectId", "name") WHERE "projectId" IS NOT NULL;

ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 200);
ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_current_version_positive"
    CHECK ("currentVersionNumber" >= 1);
ALTER TABLE "pm"."Checklist" ADD CONSTRAINT "Checklist_archived_pair"
    CHECK (("archivedAt" IS NULL) = ("archivedByUserId" IS NULL));

ALTER TABLE "pm"."ChecklistVersion" ADD CONSTRAINT "ChecklistVersion_number_positive"
    CHECK ("number" >= 1);
ALTER TABLE "pm"."ChecklistVersion" ADD CONSTRAINT "ChecklistVersion_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 200);
ALTER TABLE "pm"."ChecklistVersion" ADD CONSTRAINT "ChecklistVersion_content_hash_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_key_length"
    CHECK (char_length("sectionKey") BETWEEN 1 AND 64);
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_position_range"
    CHECK ("position" BETWEEN 0 AND 29);
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_title_length"
    CHECK (char_length("title") BETWEEN 1 AND 200);
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_signer_needs_sign_off"
    CHECK ("defaultSignerUserId" IS NULL OR "signOffRequired");
ALTER TABLE "pm"."ChecklistSection" ADD CONSTRAINT "ChecklistSection_content_hash_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "pm"."ChecklistCheck" ADD CONSTRAINT "ChecklistCheck_key_length"
    CHECK (char_length("checkKey") BETWEEN 1 AND 64);
ALTER TABLE "pm"."ChecklistCheck" ADD CONSTRAINT "ChecklistCheck_position_range"
    CHECK ("position" BETWEEN 0 AND 299);
ALTER TABLE "pm"."ChecklistCheck" ADD CONSTRAINT "ChecklistCheck_title_length"
    CHECK (char_length("title") BETWEEN 1 AND 500);

-- ─── 3) Frozen versions ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION "pm"."checklist_version_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- A cascade (the checklist's project purged) and the purge of a deleted workspace pass.
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'A checklist version is never deleted'
            USING ERRCODE = 'check_violation';
    END IF;

    -- The key rotations' re-wrap: one ciphertext for another in the one
    -- encrypted column, every other column unchanged.
    IF TG_TABLE_NAME = 'ChecklistVersion' THEN
        IF NEW."description" IS DISTINCT FROM OLD."description"
           AND OLD."description" ~ '^v[0-9]+:' AND NEW."description" ~ '^v[0-9]+:'
           AND (NEW."id", NEW."tenantId", NEW."checklistId", NEW."number", NEW."name",
                NEW."contentHash", NEW."createdByUserId", NEW."createdAt")
               IS NOT DISTINCT FROM
               (OLD."id", OLD."tenantId", OLD."checklistId", OLD."number", OLD."name",
                OLD."contentHash", OLD."createdByUserId", OLD."createdAt") THEN
            RETURN NEW;
        END IF;
    ELSIF TG_TABLE_NAME = 'ChecklistCheck' THEN
        IF NEW."guidanceText" IS DISTINCT FROM OLD."guidanceText"
           AND OLD."guidanceText" ~ '^v[0-9]+:' AND NEW."guidanceText" ~ '^v[0-9]+:'
           AND (NEW."id", NEW."tenantId", NEW."versionId", NEW."sectionId", NEW."checkKey",
                NEW."position", NEW."title", NEW."evidenceRequired", NEW."failNeedsWorkItem",
                NEW."notApplicableAllowed", NEW."workItemTypeId")
               IS NOT DISTINCT FROM
               (OLD."id", OLD."tenantId", OLD."versionId", OLD."sectionId", OLD."checkKey",
                OLD."position", OLD."title", OLD."evidenceRequired", OLD."failNeedsWorkItem",
                OLD."notApplicableAllowed", OLD."workItemTypeId") THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'A checklist version is never changed'
        USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER checklist_version_frozen
    BEFORE UPDATE OR DELETE ON "pm"."ChecklistVersion"
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_version_frozen"();
CREATE TRIGGER checklist_version_frozen
    BEFORE UPDATE OR DELETE ON "pm"."ChecklistSection"
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_version_frozen"();
CREATE TRIGGER checklist_version_frozen
    BEFORE UPDATE OR DELETE ON "pm"."ChecklistCheck"
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_version_frozen"();

-- ─── 4) Zero is never complete ────────────────────────────────────

CREATE OR REPLACE FUNCTION "pm"."checklist_version_not_empty"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "pm"."ChecklistCheck" c WHERE c."versionId" = NEW."id") THEN
        RAISE EXCEPTION 'CHECKLIST_EMPTY: a checklist version holds at least one check'
            USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "pm"."ChecklistSection" s
        WHERE s."versionId" = NEW."id"
          AND NOT EXISTS (SELECT 1 FROM "pm"."ChecklistCheck" c WHERE c."sectionId" = s."id")
    ) THEN
        RAISE EXCEPTION 'SECTION_EMPTY: every section of a checklist version holds at least one check'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER checklist_version_not_empty
    AFTER INSERT ON "pm"."ChecklistVersion"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "pm"."checklist_version_not_empty"();

-- ─── 5) Grants ────────────────────────────────────────────────────
-- No DELETE on any of them: the REVOKE is explicit because the schema's default
-- privileges grant it on every new table.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."Checklist" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."Checklist" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."ChecklistVersion" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ChecklistVersion" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."ChecklistSection" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ChecklistSection" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."ChecklistCheck" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."ChecklistCheck" FROM app_user;
    END IF;
END
$$;

-- ─── 6) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Checklist', 'ChecklistVersion', 'ChecklistSection', 'ChecklistCheck']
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
