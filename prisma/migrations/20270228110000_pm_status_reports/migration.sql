-- Islestone module 7.4b: status reports, in the `pm` schema. Two new tables and
-- one new enum: no existing row, column or index changes. The foreign keys take a
-- short lock on Tenant, User and Project while they are declared, and check no
-- row, since both tables are empty. The previous release reads neither.
--
-- `StatusReportDefinition` says what a project reports on, how often and who
-- writes it. `StatusReport` is one period of it: the figures of the project's
-- Status page as they were read, and what people wrote about them.
--
-- 1) Prisma's DDL.
-- 2) The CHECKs on lengths and shapes, and the pairing of a report's filed stamps.
-- 3) The trigger `status_report_frozen`: a filed report is never changed and never
--    deleted, a draft keeps what it is a report of, a report starts as a draft, and
--    a correction follows a report that was filed. Past a filed report it admits
--    three things: the key rotations' re-wrap of the encrypted columns, a cascade
--    (the project's purge) and the purge of a deleted workspace
--    (`"pm"."purging_deleted_workspace"`). The re-wrap is refused to `app_user`:
--    no request may put one ciphertext in the place of another, and the rotations
--    never run as it.
-- 4) Grants: a definition is archived, never deleted; a report is deleted only as
--    a draft, which the trigger holds.
-- 5) Row-level security with the module-visibility policy.
--
-- Each construct has a test (tests/integration/pm-status-reports.test.ts).

-- ─── 1) Tables ────────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."StatusReportFrequency" AS ENUM ('WEEKLY', 'EVERY_TWO_WEEKS', 'MONTHLY');

-- CreateTable
CREATE TABLE "pm"."StatusReportDefinition" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "frequency" "pm"."StatusReportFrequency" NOT NULL,
    "sections" TEXT[],
    "ownerUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "archivedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatusReportDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."StatusReport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "periodFrom" DATE NOT NULL,
    "periodTo" DATE NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "contentJson" TEXT NOT NULL,
    "factsJson" TEXT NOT NULL,
    "factsReadAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "filedAt" TIMESTAMP(3),
    "filedByUserId" TEXT,
    "contentHash" TEXT,

    CONSTRAINT "StatusReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StatusReportDefinition_tenantId_projectId_idx" ON "pm"."StatusReportDefinition"("tenantId", "projectId");

-- CreateIndex
CREATE INDEX "StatusReportDefinition_tenantId_ownerUserId_idx" ON "pm"."StatusReportDefinition"("tenantId", "ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "StatusReportDefinition_id_projectId_tenantId_key" ON "pm"."StatusReportDefinition"("id", "projectId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StatusReportDefinition_projectId_name_key" ON "pm"."StatusReportDefinition"("projectId", "name");

-- CreateIndex
CREATE INDEX "StatusReport_tenantId_projectId_createdAt_idx" ON "pm"."StatusReport"("tenantId", "projectId", "createdAt");

-- CreateIndex
CREATE INDEX "StatusReport_tenantId_definitionId_periodTo_idx" ON "pm"."StatusReport"("tenantId", "definitionId", "periodTo");

-- CreateIndex
CREATE UNIQUE INDEX "StatusReport_id_tenantId_key" ON "pm"."StatusReport"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StatusReport_definitionId_periodFrom_periodTo_revision_key" ON "pm"."StatusReport"("definitionId", "periodFrom", "periodTo", "revision");

-- AddForeignKey
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_definitionId_projectId_tenantId_fkey" FOREIGN KEY ("definitionId", "projectId", "tenantId") REFERENCES "pm"."StatusReportDefinition"("id", "projectId", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) Lengths, shapes and pairings ──────────────────────────────

ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 200);
-- An older container leaves out a key it does not know, so the keys are not listed here.
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_sections_count"
    CHECK ("sections" IS NOT NULL AND cardinality("sections") BETWEEN 1 AND 20);
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_version_positive"
    CHECK ("version" >= 1);
ALTER TABLE "pm"."StatusReportDefinition" ADD CONSTRAINT "StatusReportDefinition_archived_whole"
    CHECK (("archivedAt" IS NULL) = ("archivedByUserId" IS NULL));

ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 200);
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_period_order"
    CHECK ("periodFrom" <= "periodTo");
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_revision_positive"
    CHECK ("revision" >= 1);
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_version_positive"
    CHECK ("version" >= 1);
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_content_ciphertext"
    CHECK ("contentJson" ~ '^v[0-9]+:');
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_facts_ciphertext"
    CHECK ("factsJson" ~ '^v[0-9]+:');
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_content_hash_shape"
    CHECK ("contentHash" IS NULL OR "contentHash" ~ '^[0-9a-f]{64}$');
-- Filed whole or not at all.
ALTER TABLE "pm"."StatusReport" ADD CONSTRAINT "StatusReport_filed_whole" CHECK (
    num_nonnulls("filedAt", "filedByUserId", "contentHash") IN (0, 3)
);

-- ─── 3) The trigger ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION "pm"."status_report_frozen"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."filedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'REPORT_STARTS_AS_DRAFT: a report is drafted before it is filed'
                USING ERRCODE = 'check_violation';
        END IF;
        -- A filed report never changes again, so what is read here stays true.
        IF NEW."revision" > 1 AND NOT EXISTS (
            SELECT 1 FROM "pm"."StatusReport" r
            WHERE r."definitionId" = NEW."definitionId" AND r."periodFrom" = NEW."periodFrom" AND r."periodTo" = NEW."periodTo"
              AND r."revision" = NEW."revision" - 1 AND r."filedAt" IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'REPORT_CORRECTS_FILED: a correction follows a report that was filed'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF OLD."filedAt" IS NULL OR pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'REPORT_FILED: a filed report is never deleted'
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD."filedAt" IS NOT NULL THEN
        -- The key rotations' re-wrap: ciphertext for ciphertext, nothing else.
        IF current_setting('role') <> 'app_user'
           AND OLD."contentJson" ~ '^v[0-9]+:' AND NEW."contentJson" ~ '^v[0-9]+:'
           AND OLD."factsJson" ~ '^v[0-9]+:' AND NEW."factsJson" ~ '^v[0-9]+:'
           AND (to_jsonb(NEW) - 'contentJson' - 'factsJson') = (to_jsonb(OLD) - 'contentJson' - 'factsJson') THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'REPORT_FILED: a filed report is never changed'
            USING ERRCODE = 'check_violation';
    END IF;

    IF (NEW."id", NEW."tenantId", NEW."projectId", NEW."definitionId", NEW."name", NEW."periodFrom", NEW."periodTo", NEW."revision", NEW."createdByUserId", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."projectId", OLD."definitionId", OLD."name", OLD."periodFrom", OLD."periodTo", OLD."revision", OLD."createdByUserId", OLD."createdAt") THEN
        RAISE EXCEPTION 'REPORT_IDENTITY: a draft keeps its definition, period and revision'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER status_report_frozen
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."StatusReport"
    FOR EACH ROW EXECUTE FUNCTION "pm"."status_report_frozen"();

-- ─── 4) Grants ────────────────────────────────────────────────────
-- The REVOKEs are explicit because the schema's default privileges may grant more.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."StatusReportDefinition" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."StatusReportDefinition" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."StatusReport" TO app_user;
        REVOKE TRUNCATE ON "pm"."StatusReport" FROM app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."StatusReportDefinition" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."StatusReportDefinition" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."StatusReportDefinition" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."StatusReportDefinition" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."StatusReportDefinition" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."StatusReportDefinition" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));

ALTER TABLE "pm"."StatusReport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."StatusReport" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pm"."StatusReport" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "pm"."StatusReport" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "pm"."StatusReport" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "pm"."StatusReport" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
