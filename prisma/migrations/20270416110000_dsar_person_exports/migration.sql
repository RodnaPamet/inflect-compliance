-- F4 step 7 (owner decisions, 2027-01-01): a one-person export is prepared by
-- a handler and released by a second person, or by the same one where an
-- owner has switched on the workspace's setting, which the row records for
-- good. It is delivered once, by a one-time link valid seven days or the
-- handler's single download, and its file is deleted on delivery, expiry or
-- discard. The row and its checksum stay.

SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "DsarPersonExportStatus" AS ENUM ('PREPARED', 'RELEASED', 'DELIVERED', 'EXPIRED', 'DISCARDED');

-- CreateTable
CREATE TABLE "DsarPersonExport" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "status" "DsarPersonExportStatus" NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "summaryJson" JSONB NOT NULL,
    "sealedBy" TEXT[],
    "fileRecordId" TEXT,
    "sha256" TEXT NOT NULL,
    "sizeBytes" DOUBLE PRECISION NOT NULL,
    "releasedByUserId" TEXT,
    "releasedAt" TIMESTAMP(3),
    "releasedAlone" BOOLEAN NOT NULL DEFAULT false,
    "linkTokenHash" TEXT,
    "linkExpiresAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "deliveredBy" TEXT,
    "fileDeletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DsarPersonExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DsarExportSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "onePersonMayRelease" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "changedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DsarExportSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DsarPersonExport_linkTokenHash_key" ON "DsarPersonExport"("linkTokenHash");
CREATE INDEX "DsarPersonExport_tenantId_requestId_idx" ON "DsarPersonExport"("tenantId", "requestId");
CREATE INDEX "DsarPersonExport_tenantId_status_linkExpiresAt_idx" ON "DsarPersonExport"("tenantId", "status", "linkExpiresAt");
CREATE INDEX "DsarPersonExport_requestId_idx" ON "DsarPersonExport"("requestId");
CREATE INDEX "DsarPersonExport_fileRecordId_idx" ON "DsarPersonExport"("fileRecordId");
CREATE UNIQUE INDEX "DsarExportSetting_tenantId_key" ON "DsarExportSetting"("tenantId");

-- AddForeignKey
ALTER TABLE "DsarPersonExport" ADD CONSTRAINT "DsarPersonExport_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DsarPersonExport" ADD CONSTRAINT "DsarPersonExport_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "DataSubjectRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DsarPersonExport" ADD CONSTRAINT "DsarPersonExport_fileRecordId_fkey" FOREIGN KEY ("fileRecordId") REFERENCES "FileRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DsarExportSetting" ADD CONSTRAINT "DsarExportSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

RESET lock_timeout;

-- ─── The shape of an export at each step ───────────────────────────────────
ALTER TABLE "DsarPersonExport" ADD CONSTRAINT "DsarPersonExport_shape" CHECK (
    "sha256" ~ '^[0-9a-f]{64}$'
    AND "sizeBytes" >= 0 AND "sizeBytes" = trunc("sizeBytes")
    AND ("deliveredBy" IS NULL OR "deliveredBy" IN ('LINK', 'HANDLER'))
    -- Released: by somebody, with a link; by the preparer only as "alone".
    AND (("releasedByUserId" IS NULL) = ("releasedAt" IS NULL))
    AND ("releasedByUserId" IS NULL OR "releasedAlone" = ("releasedByUserId" = "preparedByUserId"))
    AND (NOT "releasedAlone" OR "releasedByUserId" IS NOT NULL)
    AND (("linkTokenHash" IS NULL) = ("linkExpiresAt" IS NULL))
    AND ("status" <> 'PREPARED' OR ("releasedByUserId" IS NULL AND "linkTokenHash" IS NULL AND "deliveredAt" IS NULL))
    AND ("status" <> 'RELEASED' OR ("releasedByUserId" IS NOT NULL AND "linkTokenHash" IS NOT NULL AND "deliveredAt" IS NULL AND "fileDeletedAt" IS NULL))
    AND ("status" <> 'DELIVERED' OR ("releasedByUserId" IS NOT NULL AND "deliveredAt" IS NOT NULL AND "deliveredBy" IS NOT NULL))
    AND ("status" <> 'DISCARDED' OR "releasedByUserId" IS NULL)
);

-- What was decided stays: the preparer, the file's checksum and size, who
-- released it and whether alone, and the delivery. A status moves forward
-- only; a cleared link hash or file is a deletion, never a new value.
CREATE OR REPLACE FUNCTION dsar_person_export_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    allowed boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PREPARED' THEN
            RAISE EXCEPTION 'DSAR_EXPORT_STARTS_PREPARED: an export is prepared before anything else';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."requestId" <> OLD."requestId"
       OR NEW."preparedByUserId" <> OLD."preparedByUserId" OR NEW."preparedAt" <> OLD."preparedAt"
       OR NEW."sha256" <> OLD."sha256" OR NEW."sizeBytes" <> OLD."sizeBytes"
       OR NEW."summaryJson" <> OLD."summaryJson" OR NEW."sealedBy" IS DISTINCT FROM OLD."sealedBy"
       OR (OLD."releasedByUserId" IS NOT NULL AND NEW."releasedByUserId" IS DISTINCT FROM OLD."releasedByUserId")
       OR (OLD."releasedAt" IS NOT NULL AND NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt")
       OR (OLD."releasedAlone" AND NOT NEW."releasedAlone")
       OR (OLD."deliveredAt" IS NOT NULL AND NEW."deliveredAt" IS DISTINCT FROM OLD."deliveredAt")
       OR (OLD."deliveredBy" IS NOT NULL AND NEW."deliveredBy" IS DISTINCT FROM OLD."deliveredBy")
       OR (OLD."fileDeletedAt" IS NOT NULL AND NEW."fileDeletedAt" IS DISTINCT FROM OLD."fileDeletedAt")
       OR (OLD."linkTokenHash" IS NOT NULL AND NEW."linkTokenHash" IS DISTINCT FROM OLD."linkTokenHash")
       OR (OLD."linkExpiresAt" IS NOT NULL AND NEW."linkExpiresAt" IS DISTINCT FROM OLD."linkExpiresAt")
       OR (OLD."fileRecordId" IS NULL AND NEW."fileRecordId" IS NOT NULL)
       OR (OLD."fileRecordId" IS NOT NULL AND NEW."fileRecordId" IS NOT NULL AND NEW."fileRecordId" <> OLD."fileRecordId") THEN
        RAISE EXCEPTION 'DSAR_EXPORT_FIXED: what an export recorded does not change';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT (
        (OLD."status" = 'PREPARED' AND NEW."status" IN ('RELEASED', 'DISCARDED'))
        OR (OLD."status" = 'RELEASED' AND NEW."status" IN ('DELIVERED', 'EXPIRED'))
    ) THEN
        RAISE EXCEPTION 'DSAR_EXPORT_STATUS_FORWARD: % does not follow %', NEW."status", OLD."status";
    END IF;
    -- One person released it alone only while the workspace allows it.
    IF NEW."releasedAlone" AND NOT OLD."releasedAlone" THEN
        SELECT s."onePersonMayRelease" INTO allowed FROM "DsarExportSetting" s WHERE s."tenantId" = NEW."tenantId";
        IF allowed IS NOT TRUE THEN
            RAISE EXCEPTION 'DSAR_EXPORT_NEEDS_A_SECOND_PERSON: this workspace does not let one person release an export';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS dsar_person_export_guard ON "DsarPersonExport";
CREATE TRIGGER dsar_person_export_guard BEFORE INSERT OR UPDATE ON "DsarPersonExport"
    FOR EACH ROW EXECUTE FUNCTION dsar_person_export_guard();

-- ─── The setting: one version at a time ────────────────────────────────────
ALTER TABLE "DsarExportSetting" ADD CONSTRAINT "DsarExportSetting_version" CHECK ("version" >= 1);

CREATE OR REPLACE FUNCTION dsar_export_setting_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."createdAt" <> OLD."createdAt" OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'DSAR_EXPORT_SETTING_FIXED: a change is the next version of the workspace''s setting';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS dsar_export_setting_guard ON "DsarExportSetting";
CREATE TRIGGER dsar_export_setting_guard BEFORE UPDATE ON "DsarExportSetting"
    FOR EACH ROW EXECUTE FUNCTION dsar_export_setting_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "DsarPersonExport" TO app_user;
        REVOKE DELETE ON "DsarPersonExport" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "DsarExportSetting" TO app_user;
        REVOKE DELETE ON "DsarExportSetting" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['DsarPersonExport', 'DsarExportSetting']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
    END LOOP;
END
$$;
