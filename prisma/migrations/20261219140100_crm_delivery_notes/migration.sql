-- Inflect Business P10.3: delivery-note templates and delivery notes.
--
-- A sales manager keeps delivery-note TEMPLATES, each a series of frozen
-- VERSIONS: a layout, controlled custom fields (a key, a kind, whether
-- required, labels in both languages, bounds), a closing line per language
-- and whether lines show their warehouse and lot. Fulfilment issues ONE
-- delivery NOTE per delivery read from the stock provider, from the latest
-- version of a template still offered, numbered per workspace and stored as a
-- PDF whose SHA-256 the note and its file record both name. The note's
-- delivery date is the movement's, kept apart from the order's dates.
--
-- Additive: three tables, read and written by CRM alone (no workspace in
-- production holds CRM). Nothing reaches a stock system or sends anything.
-- CreateTable
CREATE TABLE "CrmDeliveryNoteTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "templateLabel" TEXT NOT NULL,
    "templateLabelKey" TEXT NOT NULL,
    "latestVersion" INTEGER NOT NULL DEFAULT 1,
    "retiredAt" TIMESTAMP(3),
    "retiredByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDeliveryNoteTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDeliveryNoteTemplateVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "layout" TEXT NOT NULL,
    "fieldsJson" JSONB NOT NULL,
    "closingLineEn" TEXT,
    "closingLineBg" TEXT,
    "showWarehouse" BOOLEAN NOT NULL,
    "showLot" BOOLEAN NOT NULL,
    "definitionHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmDeliveryNoteTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDeliveryNote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "noteNumber" INTEGER NOT NULL,
    "orderId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateVersionId" TEXT NOT NULL,
    "locale" "CrmQuoteDocumentLocale" NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL,
    "deliverToAddress" TEXT NOT NULL,
    "deliveryFieldValues" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "fileRecordId" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "issuedByUserId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmDeliveryNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmDeliveryNoteTemplate_tenantId_createdAt_idx" ON "CrmDeliveryNoteTemplate"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNoteTemplate_tenantId_id_key" ON "CrmDeliveryNoteTemplate"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNoteTemplate_tenantId_templateLabelKey_key" ON "CrmDeliveryNoteTemplate"("tenantId", "templateLabelKey");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNoteTemplateVersion_tenantId_id_key" ON "CrmDeliveryNoteTemplateVersion"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNoteTemplateVersion_tenantId_templateId_versionN_key" ON "CrmDeliveryNoteTemplateVersion"("tenantId", "templateId", "versionNumber");

-- CreateIndex
CREATE INDEX "CrmDeliveryNote_tenantId_orderId_issuedAt_idx" ON "CrmDeliveryNote"("tenantId", "orderId", "issuedAt");

-- CreateIndex
CREATE INDEX "CrmDeliveryNote_tenantId_templateId_idx" ON "CrmDeliveryNote"("tenantId", "templateId");

-- CreateIndex
CREATE INDEX "CrmDeliveryNote_tenantId_templateVersionId_idx" ON "CrmDeliveryNote"("tenantId", "templateVersionId");

-- CreateIndex
CREATE INDEX "CrmDeliveryNote_tenantId_fileRecordId_idx" ON "CrmDeliveryNote"("tenantId", "fileRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNote_tenantId_id_key" ON "CrmDeliveryNote"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNote_tenantId_noteNumber_key" ON "CrmDeliveryNote"("tenantId", "noteNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNote_tenantId_movementId_key" ON "CrmDeliveryNote"("tenantId", "movementId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDeliveryNote_tenantId_commandId_key" ON "CrmDeliveryNote"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmDeliveryNoteTemplate" ADD CONSTRAINT "CrmDeliveryNoteTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNoteTemplateVersion" ADD CONSTRAINT "CrmDeliveryNoteTemplateVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNoteTemplateVersion" ADD CONSTRAINT "CrmDeliveryNoteTemplateVersion_tenantId_templateId_fkey" FOREIGN KEY ("tenantId", "templateId") REFERENCES "CrmDeliveryNoteTemplate"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "CrmSalesOrder"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_tenantId_movementId_fkey" FOREIGN KEY ("tenantId", "movementId") REFERENCES "CrmStockMovement"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_tenantId_templateId_fkey" FOREIGN KEY ("tenantId", "templateId") REFERENCES "CrmDeliveryNoteTemplate"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_tenantId_templateVersionId_fkey" FOREIGN KEY ("tenantId", "templateVersionId") REFERENCES "CrmDeliveryNoteTemplateVersion"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE NO ACTION ON UPDATE CASCADE;


-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "CrmDeliveryNoteTemplate" ADD CONSTRAINT "CrmDeliveryNoteTemplate_shape"
    CHECK (
        char_length("templateLabel") BETWEEN 1 AND 80
        AND char_length("templateLabelKey") BETWEEN 1 AND 80
        AND "latestVersion" >= 1
        AND "version" >= 1
        AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
    );

ALTER TABLE "CrmDeliveryNoteTemplateVersion" ADD CONSTRAINT "CrmDeliveryNoteTemplateVersion_shape"
    CHECK (
        "versionNumber" >= 1
        AND "layout" = 'crm-delivery-note/1'
        AND jsonb_typeof("fieldsJson") = 'array'
        AND jsonb_array_length("fieldsJson") <= 10
        AND ("closingLineEn" IS NULL OR char_length("closingLineEn") BETWEEN 1 AND 300)
        AND ("closingLineBg" IS NULL OR char_length("closingLineBg") BETWEEN 1 AND 300)
        AND "definitionHash" ~ '^[0-9a-f]{64}$'
    );

ALTER TABLE "CrmDeliveryNote" ADD CONSTRAINT "CrmDeliveryNote_shape"
    CHECK (
        "noteNumber" >= 1
        AND "contentHash" ~ '^[0-9a-f]{64}$'
        AND "sha256" ~ '^[0-9a-f]{64}$'
        AND "sizeBytes" > 0
        AND char_length("commandId") BETWEEN 8 AND 200
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND char_length("deliverToAddress") >= 1
        AND char_length("deliveryFieldValues") >= 1
    );

-- ─── A template moves its version by one with every change ─────────────────
-- It starts at version 1 with version 1 of its definition. Afterwards a
-- change names a new latest version (by one), a new label, or its
-- retirement, and moves the version by one; who made it and when stay. A
-- retired template is final.
CREATE OR REPLACE FUNCTION crm_delivery_note_template_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."latestVersion" <> 1 OR NEW."retiredAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_FRESH: a delivery-note template starts at version 1, offered';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."retiredAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_RETIRED: a retired delivery-note template is never changed';
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_FROZEN: a template''s workspace and creation are never changed';
    END IF;
    IF NEW."version" <> OLD."version" + 1
       OR NEW."latestVersion" NOT IN (OLD."latestVersion", OLD."latestVersion" + 1) THEN
        RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_VERSION: every change to a template moves its version by one, and its latest version by at most one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_delivery_note_template_guard ON "CrmDeliveryNoteTemplate";
CREATE TRIGGER crm_delivery_note_template_guard
    BEFORE INSERT OR UPDATE ON "CrmDeliveryNoteTemplate"
    FOR EACH ROW EXECUTE FUNCTION crm_delivery_note_template_guard();

-- ─── A template version is written once, as the template's latest ──────────
CREATE OR REPLACE FUNCTION crm_delivery_note_template_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    tpl record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_VERSION_WRITTEN_ONCE: a template version is never changed';
    END IF;
    SELECT "latestVersion", "retiredAt" INTO tpl
      FROM "CrmDeliveryNoteTemplate" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."templateId";
    IF NOT FOUND OR tpl."retiredAt" IS NOT NULL OR tpl."latestVersion" IS DISTINCT FROM NEW."versionNumber" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_TEMPLATE_VERSION_STEP: a version is written as its offered template''s latest';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_delivery_note_template_version_guard ON "CrmDeliveryNoteTemplateVersion";
CREATE TRIGGER crm_delivery_note_template_version_guard
    BEFORE INSERT OR UPDATE ON "CrmDeliveryNoteTemplateVersion"
    FOR EACH ROW EXECUTE FUNCTION crm_delivery_note_template_version_guard();

-- ─── A note is its delivery's, from an offered template's latest version ───
-- On insert it names an APPLIED DELIVERY read onto the note's order, its
-- delivery date is that movement's, the version is its template's latest and
-- the template is still offered, and the file record holds the same bytes.
-- The one admitted update is a key-rotation sweep re-wrapping the two
-- encrypted columns.
CREATE OR REPLACE FUNCTION crm_delivery_note_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    tpl record;
    ver_template text;
    ver_number int;
    file_sha text;
    file_size int;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'deliverToAddress' - 'deliveryFieldValues') IS DISTINCT FROM (to_jsonb(OLD) - 'deliverToAddress' - 'deliveryFieldValues')
           OR (NEW."deliverToAddress" IS DISTINCT FROM OLD."deliverToAddress"
               AND NOT (OLD."deliverToAddress" ~ '^v[12]:' AND NEW."deliverToAddress" ~ '^v2:'))
           OR (NEW."deliveryFieldValues" IS DISTINCT FROM OLD."deliveryFieldValues"
               AND NOT (OLD."deliveryFieldValues" ~ '^v[12]:' AND NEW."deliveryFieldValues" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_DELIVERY_NOTE_WRITTEN_ONCE: a delivery note is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "kind", "state", "orderId", "occurredAt" INTO mv
      FROM "CrmStockMovement" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId";
    IF NOT FOUND OR mv."kind" IS DISTINCT FROM 'DELIVERY' OR mv."state" IS DISTINCT FROM 'APPLIED'
       OR mv."orderId" IS DISTINCT FROM NEW."orderId" OR mv."occurredAt" IS DISTINCT FROM NEW."deliveredAt" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_MOVEMENT: a delivery note names a delivery read onto its order, and that delivery''s date';
    END IF;
    SELECT "latestVersion", "retiredAt" INTO tpl
      FROM "CrmDeliveryNoteTemplate" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."templateId";
    SELECT "templateId", "versionNumber" INTO ver_template, ver_number
      FROM "CrmDeliveryNoteTemplateVersion" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."templateVersionId";
    IF tpl."retiredAt" IS NOT NULL OR ver_template IS DISTINCT FROM NEW."templateId"
       OR ver_number IS DISTINCT FROM tpl."latestVersion" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_TEMPLATE: a delivery note is issued from the latest version of a template still offered';
    END IF;
    SELECT "sha256", "sizeBytes" INTO file_sha, file_size
      FROM "FileRecord" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."fileRecordId";
    IF file_sha IS DISTINCT FROM NEW."sha256" OR file_size IS DISTINCT FROM NEW."sizeBytes" THEN
        RAISE EXCEPTION 'CRM_DELIVERY_NOTE_FILE: a delivery note names a file record holding its own bytes';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_delivery_note_guard ON "CrmDeliveryNote";
CREATE TRIGGER crm_delivery_note_guard
    BEFORE INSERT OR UPDATE ON "CrmDeliveryNote"
    FOR EACH ROW EXECUTE FUNCTION crm_delivery_note_guard();

-- None is deleted by the application. A tenant purge, run by the owning
-- role's referential actions, removes them with the workspace.
DO $$
DECLARE
    t text;
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        FOREACH t IN ARRAY ARRAY['CrmDeliveryNoteTemplate', 'CrmDeliveryNoteTemplateVersion', 'CrmDeliveryNote'] LOOP
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
            EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
        END LOOP;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on the order tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmDeliveryNoteTemplate', 'CrmDeliveryNoteTemplateVersion', 'CrmDeliveryNote'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
