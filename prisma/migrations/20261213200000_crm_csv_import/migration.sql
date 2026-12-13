-- Inflect Business P03.3: CRM CSV import.
--
-- A file is staged (every row kept as received, encrypted), mapped by a person
-- (a dry run that plans every row), and committed in chunks a caller can
-- resume. Every write a commit makes is journalled, so a batch can be
-- reversed: a record it created is removed only while unchanged since, and a
-- consent withdrawal is never undone. An alias remembers which record a
-- source row became, so a replayed or split file needs no second decision.
--
-- Additive only: four new tables, their enums and one timeline kind. Nothing
-- reads them unless a workspace holds CRM, and no workspace in production does.

-- CreateEnum
CREATE TYPE "CrmImportKind" AS ENUM ('ACCOUNTS', 'PEOPLE');

-- CreateEnum
CREATE TYPE "CrmImportStatus" AS ENUM ('STAGED', 'READY', 'COMMITTING', 'PAUSED', 'COMMITTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "CrmImportRowStatus" AS ENUM ('STAGED', 'REJECTED', 'READY', 'NEEDS_REVIEW', 'SKIPPED', 'COMMITTED');

-- CreateEnum
CREATE TYPE "CrmImportRowPlan" AS ENUM ('CREATE', 'MATCH');

-- CreateEnum
CREATE TYPE "CrmImportEffect" AS ENUM ('ACCOUNT_CREATED', 'PERSON_CREATED', 'IDENTIFIER_ADDED', 'PERSON_LINKED', 'ALIAS_ADDED', 'CONSENT_WITHDRAWN');

-- CreateEnum
CREATE TYPE "CrmImportReversal" AS ENUM ('REVERSED', 'KEPT_CHANGED', 'KEPT_SUPPRESSION', 'ALREADY_GONE');

-- AlterEnum
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'PERSON_UNLINKED';

-- CreateTable
CREATE TABLE "CrmImportBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "CrmImportKind" NOT NULL,
    "status" "CrmImportStatus" NOT NULL DEFAULT 'STAGED',
    "importKey" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "encoding" TEXT NOT NULL,
    "delimiter" TEXT NOT NULL,
    "headersJson" JSONB NOT NULL,
    "mappingJson" JSONB,
    "defaultJurisdiction" TEXT,
    "rowCount" INTEGER NOT NULL,
    "createdByUserId" TEXT,
    "committedByUserId" TEXT,
    "committedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "reversedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmImportRow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "stagedCells" TEXT NOT NULL,
    "status" "CrmImportRowStatus" NOT NULL DEFAULT 'STAGED',
    "rowKey" TEXT,
    "plan" "CrmImportRowPlan",
    "rejectReason" TEXT,
    "matchBasis" TEXT,
    "targetAccountId" TEXT,
    "targetPersonId" TEXT,
    "linkAccountId" TEXT,
    "suggestedIds" TEXT[],
    "sameAsLine" INTEGER,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmImportAlias" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "CrmImportKind" NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "rowKey" TEXT NOT NULL,
    "accountId" TEXT,
    "personId" TEXT,
    "batchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmImportAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmImportJournalEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "effect" "CrmImportEffect" NOT NULL,
    "accountId" TEXT,
    "personId" TEXT,
    "accountPersonId" TEXT,
    "identifierId" TEXT,
    "aliasId" TEXT,
    "consentEventId" TEXT,
    "recordVersion" INTEGER,
    "reversal" "CrmImportReversal",
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmImportJournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmImportBatch_tenantId_createdAt_idx" ON "CrmImportBatch"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportBatch_tenantId_id_key" ON "CrmImportBatch"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportBatch_tenantId_importKey_key" ON "CrmImportBatch"("tenantId", "importKey");

-- CreateIndex
CREATE INDEX "CrmImportRow_tenantId_batchId_status_lineNumber_idx" ON "CrmImportRow"("tenantId", "batchId", "status", "lineNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportRow_tenantId_id_key" ON "CrmImportRow"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportRow_tenantId_batchId_lineNumber_key" ON "CrmImportRow"("tenantId", "batchId", "lineNumber");

-- CreateIndex
CREATE INDEX "CrmImportAlias_tenantId_accountId_idx" ON "CrmImportAlias"("tenantId", "accountId");

-- CreateIndex
CREATE INDEX "CrmImportAlias_tenantId_personId_idx" ON "CrmImportAlias"("tenantId", "personId");

-- CreateIndex
CREATE INDEX "CrmImportAlias_tenantId_batchId_idx" ON "CrmImportAlias"("tenantId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportAlias_tenantId_id_key" ON "CrmImportAlias"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportAlias_tenantId_kind_sourceCode_rowKey_key" ON "CrmImportAlias"("tenantId", "kind", "sourceCode", "rowKey");

-- CreateIndex
CREATE INDEX "CrmImportJournalEntry_tenantId_batchId_createdAt_idx" ON "CrmImportJournalEntry"("tenantId", "batchId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmImportJournalEntry_tenantId_rowId_idx" ON "CrmImportJournalEntry"("tenantId", "rowId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmImportJournalEntry_tenantId_id_key" ON "CrmImportJournalEntry"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CrmImportBatch" ADD CONSTRAINT "CrmImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportRow" ADD CONSTRAINT "CrmImportRow_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportRow" ADD CONSTRAINT "CrmImportRow_tenantId_batchId_fkey" FOREIGN KEY ("tenantId", "batchId") REFERENCES "CrmImportBatch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportAlias" ADD CONSTRAINT "CrmImportAlias_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportAlias" ADD CONSTRAINT "CrmImportAlias_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportAlias" ADD CONSTRAINT "CrmImportAlias_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportJournalEntry" ADD CONSTRAINT "CrmImportJournalEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmImportJournalEntry" ADD CONSTRAINT "CrmImportJournalEntry_tenantId_batchId_fkey" FOREIGN KEY ("tenantId", "batchId") REFERENCES "CrmImportBatch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "CrmImportBatch" ADD CONSTRAINT "CrmImportBatch_shape"
    CHECK (
        length("importKey") BETWEEN 8 AND 200
        AND "fileHash" ~ '^[0-9a-f]{64}$'
        AND "sourceCode" ~ '^[a-z0-9][a-z0-9_-]{0,39}$'
        AND "encoding" IN ('utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'windows-1252')
        AND "delimiter" IN (',', ';', E'\t')
        AND jsonb_typeof("headersJson") = 'array'
        AND ("mappingJson" IS NULL OR jsonb_typeof("mappingJson") = 'object')
        AND ("defaultJurisdiction" IS NULL OR "defaultJurisdiction" ~ '^[A-Z]{2}$')
        AND "rowCount" BETWEEN 1 AND 5000
        AND "version" >= 1
    );
-- A batch past STAGED has a mapping; a reversed batch says when and by whom.
ALTER TABLE "CrmImportBatch" ADD CONSTRAINT "CrmImportBatch_state"
    CHECK (
        ("status" = 'STAGED' OR "mappingJson" IS NOT NULL)
        AND (("status" = 'REVERSED') = ("reversedAt" IS NOT NULL))
        AND ("status" <> 'REVERSED' OR "reversedByUserId" IS NOT NULL)
    );

-- A batch keeps its workspace, its kind, its key, its file and its source;
-- a reversed batch stays reversed.
CREATE OR REPLACE FUNCTION crm_import_batch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    IF NEW."kind" IS DISTINCT FROM OLD."kind"
       OR NEW."importKey" IS DISTINCT FROM OLD."importKey"
       OR NEW."fileHash" IS DISTINCT FROM OLD."fileHash"
       OR NEW."sourceCode" IS DISTINCT FROM OLD."sourceCode"
       OR NEW."headersJson" IS DISTINCT FROM OLD."headersJson"
       OR NEW."rowCount" IS DISTINCT FROM OLD."rowCount" THEN
        RAISE EXCEPTION 'CRM_IMPORT_BATCH_FIXED: an import keeps its key, file and source';
    END IF;
    IF OLD."status" = 'REVERSED' THEN
        RAISE EXCEPTION 'CRM_IMPORT_BATCH_REVERSED: a reversed import stays reversed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_import_batch_guard ON "CrmImportBatch";
CREATE TRIGGER crm_import_batch_guard
    BEFORE UPDATE ON "CrmImportBatch"
    FOR EACH ROW EXECUTE FUNCTION crm_import_batch_guard();

-- A rejected row says why, in a code; a planned row has a plan, and a match
-- names what it matches; a decision says who decided.
ALTER TABLE "CrmImportRow" ADD CONSTRAINT "CrmImportRow_shape"
    CHECK (
        "lineNumber" >= 2
        AND ("rejectReason" IS NULL OR "rejectReason" ~ '^[A-Z][A-Z_]{1,39}$')
        AND (("status" = 'REJECTED') = ("rejectReason" IS NOT NULL))
        AND ("status" NOT IN ('READY', 'COMMITTED') OR "plan" IS NOT NULL)
        AND ("plan" IS DISTINCT FROM 'MATCH' OR "targetAccountId" IS NOT NULL OR "targetPersonId" IS NOT NULL)
        AND ("status" IN ('STAGED', 'REJECTED') OR "rowKey" ~ '^(ext|sha):.+$')
        AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
        AND (("status" = 'COMMITTED') = ("committedAt" IS NOT NULL))
        AND cardinality("suggestedIds") <= 5
    );

CREATE OR REPLACE FUNCTION crm_import_row_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."batchId" IS DISTINCT FROM OLD."batchId"
       OR NEW."lineNumber" IS DISTINCT FROM OLD."lineNumber" THEN
        RAISE EXCEPTION 'CRM_IMPORT_ROW_FIXED: a row keeps its import and its line';
    END IF;
    IF OLD."status" = 'COMMITTED' THEN
        RAISE EXCEPTION 'CRM_IMPORT_ROW_COMMITTED: a committed row is history';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_import_row_guard ON "CrmImportRow";
CREATE TRIGGER crm_import_row_guard
    BEFORE UPDATE ON "CrmImportRow"
    FOR EACH ROW EXECUTE FUNCTION crm_import_row_guard();

-- An alias names exactly the record its kind says, and is never changed
-- (it is removed with its record, or by reversing the import that made it).
ALTER TABLE "CrmImportAlias" ADD CONSTRAINT "CrmImportAlias_shape"
    CHECK (
        "rowKey" ~ '^(ext|sha):.+$'
        AND length("rowKey") <= 200
        AND "sourceCode" ~ '^[a-z0-9][a-z0-9_-]{0,39}$'
        AND (
            ("kind" = 'ACCOUNTS' AND "accountId" IS NOT NULL AND "personId" IS NULL)
            OR ("kind" = 'PEOPLE' AND "personId" IS NOT NULL AND "accountId" IS NULL)
        )
    );
DROP TRIGGER IF EXISTS crm_import_alias_written_once ON "CrmImportAlias";
CREATE TRIGGER crm_import_alias_written_once
    BEFORE UPDATE ON "CrmImportAlias"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();

-- A journal entry names what its effect touched.
ALTER TABLE "CrmImportJournalEntry" ADD CONSTRAINT "CrmImportJournalEntry_names_its_record"
    CHECK (
        CASE "effect"
            WHEN 'ACCOUNT_CREATED' THEN "accountId" IS NOT NULL AND "recordVersion" IS NOT NULL
            WHEN 'PERSON_CREATED' THEN "personId" IS NOT NULL AND "recordVersion" IS NOT NULL
            WHEN 'IDENTIFIER_ADDED' THEN "identifierId" IS NOT NULL AND "accountId" IS NOT NULL
            WHEN 'PERSON_LINKED' THEN "accountPersonId" IS NOT NULL AND "accountId" IS NOT NULL AND "personId" IS NOT NULL
            WHEN 'ALIAS_ADDED' THEN "aliasId" IS NOT NULL
            WHEN 'CONSENT_WITHDRAWN' THEN "consentEventId" IS NOT NULL
        END
        AND (("reversal" IS NULL) = ("reversedAt" IS NULL))
        AND ("reversal" IS DISTINCT FROM 'KEPT_SUPPRESSION' OR "effect" = 'CONSENT_WITHDRAWN')
        AND ("effect" <> 'CONSENT_WITHDRAWN' OR "reversal" IS NULL OR "reversal" = 'KEPT_SUPPRESSION')
    );

-- The journal is append-only: the one change it admits is the reversal stamp,
-- set once, with every other column unchanged.
CREATE OR REPLACE FUNCTION crm_import_journal_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."reversal" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_IMPORT_JOURNAL_ONE_WAY: a reversal is recorded once';
    END IF;
    IF NEW."reversal" IS NULL
       OR (to_jsonb(NEW) - 'reversal' - 'reversedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'reversal' - 'reversedAt') THEN
        RAISE EXCEPTION 'CRM_IMPORT_JOURNAL_ONE_WAY: a journal entry is never changed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_import_journal_one_way ON "CrmImportJournalEntry";
CREATE TRIGGER crm_import_journal_one_way
    BEFORE UPDATE ON "CrmImportJournalEntry"
    FOR EACH ROW EXECUTE FUNCTION crm_import_journal_one_way();

-- An import and its journal are never deleted by the application (a tenant
-- purge, run by the owning role's referential actions, removes them). Staged
-- rows may be replaced by re-mapping, and an alias is removed by reversal.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "CrmImportRow", "CrmImportAlias" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmImportBatch", "CrmImportJournalEntry" TO app_user;
        REVOKE DELETE ON "CrmImportBatch", "CrmImportJournalEntry" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P03.1a's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmImportBatch', 'CrmImportRow', 'CrmImportAlias', 'CrmImportJournalEntry']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
