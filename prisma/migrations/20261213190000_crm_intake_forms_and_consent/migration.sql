-- Inflect Business P03.1b: CRM intake forms and consent.
--
-- A workspace publishes a form; a prospect submits it to the public endpoint,
-- which finds the workspace through the form's public id. A version is written
-- once, by publishing. A submission names its version, its idempotency key and
-- the lead it made or added to. Consent is a history per contact point (by its
-- keyed hash) and purpose: granted only by a form, with the words agreed to;
-- the latest event decides.
--
-- Additive only: four new tables, their enums, one nullable column on CrmLead
-- and one timeline kind. Nothing reads them unless a workspace holds CRM, and
-- no workspace in production does.

-- CreateEnum
CREATE TYPE "CrmIntakeFormStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CrmIntakeOutcome" AS ENUM ('NEW_LEAD', 'ADDED_TO_OPEN_LEAD');

-- CreateEnum
CREATE TYPE "CrmContactChannel" AS ENUM ('EMAIL', 'PHONE');

-- CreateEnum
CREATE TYPE "CrmConsentKind" AS ENUM ('GRANTED', 'WITHDRAWN');

-- AlterEnum
ALTER TYPE "CrmTimelineKind" ADD VALUE IF NOT EXISTS 'ENQUIRY_RECEIVED';

-- AlterTable
ALTER TABLE "CrmLead" ADD COLUMN     "sourceCode" TEXT;

-- CreateTable
CREATE TABLE "CrmIntakeForm" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "status" "CrmIntakeFormStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedVersion" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmIntakeForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmIntakeFormVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "fieldsJson" JSONB NOT NULL,
    "consentPurposesJson" JSONB NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "assigneeUserIds" TEXT[],
    "defaultJurisdiction" TEXT,
    "publishedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmIntakeFormVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmIntakeSubmission" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "formVersionId" TEXT NOT NULL,
    "submissionKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "outcome" "CrmIntakeOutcome" NOT NULL,
    "leadId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmIntakeSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmConsentEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channel" "CrmContactChannel" NOT NULL,
    "contactHash" TEXT NOT NULL,
    "purposeKey" TEXT NOT NULL,
    "kind" "CrmConsentKind" NOT NULL,
    "source" "CrmRecordSource" NOT NULL,
    "submissionId" TEXT,
    "formVersionId" TEXT,
    "labelHash" TEXT,
    "recordedByUserId" TEXT,
    "withdrawalCode" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmConsentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeForm_publicId_key" ON "CrmIntakeForm"("publicId");

-- CreateIndex
CREATE INDEX "CrmIntakeForm_tenantId_createdAt_idx" ON "CrmIntakeForm"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeForm_tenantId_id_key" ON "CrmIntakeForm"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeFormVersion_tenantId_id_key" ON "CrmIntakeFormVersion"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeFormVersion_tenantId_formId_number_key" ON "CrmIntakeFormVersion"("tenantId", "formId", "number");

-- CreateIndex
CREATE INDEX "CrmIntakeSubmission_tenantId_formVersionId_idx" ON "CrmIntakeSubmission"("tenantId", "formVersionId");

-- CreateIndex
CREATE INDEX "CrmIntakeSubmission_tenantId_leadId_idx" ON "CrmIntakeSubmission"("tenantId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeSubmission_tenantId_id_key" ON "CrmIntakeSubmission"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIntakeSubmission_tenantId_formId_submissionKey_key" ON "CrmIntakeSubmission"("tenantId", "formId", "submissionKey");

-- CreateIndex
CREATE INDEX "CrmConsentEvent_tenantId_channel_contactHash_occurredAt_idx" ON "CrmConsentEvent"("tenantId", "channel", "contactHash", "occurredAt");

-- CreateIndex
CREATE INDEX "CrmConsentEvent_tenantId_submissionId_idx" ON "CrmConsentEvent"("tenantId", "submissionId");

-- CreateIndex
CREATE INDEX "CrmConsentEvent_tenantId_formVersionId_idx" ON "CrmConsentEvent"("tenantId", "formVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmConsentEvent_tenantId_id_key" ON "CrmConsentEvent"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CrmIntakeForm" ADD CONSTRAINT "CrmIntakeForm_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_tenantId_formId_fkey" FOREIGN KEY ("tenantId", "formId") REFERENCES "CrmIntakeForm"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_tenantId_formId_fkey" FOREIGN KEY ("tenantId", "formId") REFERENCES "CrmIntakeForm"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_tenantId_formVersionId_fkey" FOREIGN KEY ("tenantId", "formVersionId") REFERENCES "CrmIntakeFormVersion"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_tenantId_leadId_fkey" FOREIGN KEY ("tenantId", "leadId") REFERENCES "CrmLead"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_tenantId_submissionId_fkey" FOREIGN KEY ("tenantId", "submissionId") REFERENCES "CrmIntakeSubmission"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_tenantId_formVersionId_fkey" FOREIGN KEY ("tenantId", "formVersionId") REFERENCES "CrmIntakeFormVersion"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;



-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "CrmIntakeForm" ADD CONSTRAINT "CrmIntakeForm_version_positive" CHECK ("version" >= 1);
ALTER TABLE "CrmIntakeForm" ADD CONSTRAINT "CrmIntakeForm_public_id_shape"
    CHECK ("publicId" ~ '^cif_[A-Za-z0-9_-]{22}$');
ALTER TABLE "CrmIntakeForm" ADD CONSTRAINT "CrmIntakeForm_title_present"
    CHECK (length(btrim("title")) BETWEEN 1 AND 200);
-- A draft has never been published; a live or paused form names its version.
ALTER TABLE "CrmIntakeForm" ADD CONSTRAINT "CrmIntakeForm_published_version"
    CHECK (
        ("publishedVersion" IS NULL OR "publishedVersion" >= 1)
        AND ("status" <> 'DRAFT' OR "publishedVersion" IS NULL)
        AND ("status" NOT IN ('PUBLISHED', 'PAUSED') OR "publishedVersion" IS NOT NULL)
    );

-- A form keeps its workspace and its public address; an archived form stays
-- archived; the published version only moves forward.
CREATE OR REPLACE FUNCTION crm_intake_form_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    IF NEW."publicId" IS DISTINCT FROM OLD."publicId" THEN
        RAISE EXCEPTION 'CRM_INTAKE_FORM_ADDRESS_FIXED: a form keeps its public address';
    END IF;
    IF OLD."status" = 'ARCHIVED' AND (
           NEW."status" IS DISTINCT FROM OLD."status"
        OR NEW."publishedVersion" IS DISTINCT FROM OLD."publishedVersion") THEN
        RAISE EXCEPTION 'CRM_INTAKE_FORM_ARCHIVED: an archived form stays archived';
    END IF;
    IF OLD."publishedVersion" IS NOT NULL AND (
           NEW."publishedVersion" IS NULL OR NEW."publishedVersion" < OLD."publishedVersion") THEN
        RAISE EXCEPTION 'CRM_INTAKE_FORM_VERSION_FORWARD: a published version only moves forward';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_intake_form_guard ON "CrmIntakeForm";
CREATE TRIGGER crm_intake_form_guard
    BEFORE UPDATE ON "CrmIntakeForm"
    FOR EACH ROW EXECUTE FUNCTION crm_intake_form_guard();

ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_number_positive" CHECK ("number" >= 1);
ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_source_code_shape"
    CHECK ("sourceCode" ~ '^[a-z0-9][a-z0-9_-]{0,39}$');
ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_jurisdiction_shape"
    CHECK ("defaultJurisdiction" IS NULL OR "defaultJurisdiction" ~ '^[A-Z]{2}$');
ALTER TABLE "CrmIntakeFormVersion" ADD CONSTRAINT "CrmIntakeFormVersion_lists"
    CHECK (
        jsonb_typeof("fieldsJson") = 'array'
        AND jsonb_typeof("consentPurposesJson") = 'array'
        AND cardinality("assigneeUserIds") <= 5
    );

ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_key_shape"
    CHECK (length("submissionKey") BETWEEN 8 AND 200);
ALTER TABLE "CrmIntakeSubmission" ADD CONSTRAINT "CrmIntakeSubmission_payload_hash_shape"
    CHECK ("payloadHash" ~ '^[0-9a-f]{64}$');

-- Consent is granted only by a form, with its evidence: the submission, the
-- version and the hash of the exact words agreed to. An import or a seller
-- can only record a withdrawal, never a grant. A withdrawal carries a code.
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_purpose_shape"
    CHECK ("purposeKey" ~ '^([a-z][a-z0-9_]{1,39}|\*)$');
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_contact_present"
    CHECK (length("contactHash") > 0);
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_grant_evidence"
    CHECK (
        "kind" <> 'GRANTED' OR (
            "source" = 'FORM'
            AND "submissionId" IS NOT NULL
            AND "formVersionId" IS NOT NULL
            AND "labelHash" ~ '^[0-9a-f]{64}$'
            AND "purposeKey" <> '*'
            AND "withdrawalCode" IS NULL
        )
    );
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_withdrawal_code"
    CHECK ("kind" <> 'WITHDRAWN' OR "withdrawalCode" ~ '^[A-Z][A-Z_]{1,39}$');
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_manual_by_someone"
    CHECK ("source" <> 'MANUAL' OR "recordedByUserId" IS NOT NULL);

-- A version, a submission and a consent fact are written once and never
-- changed, for every writer.
CREATE OR REPLACE FUNCTION crm_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_WRITTEN_ONCE: % rows are never changed', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS crm_intake_form_version_written_once ON "CrmIntakeFormVersion";
CREATE TRIGGER crm_intake_form_version_written_once
    BEFORE UPDATE ON "CrmIntakeFormVersion"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();
DROP TRIGGER IF EXISTS crm_intake_submission_written_once ON "CrmIntakeSubmission";
CREATE TRIGGER crm_intake_submission_written_once
    BEFORE UPDATE ON "CrmIntakeSubmission"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();
DROP TRIGGER IF EXISTS crm_consent_event_written_once ON "CrmConsentEvent";
CREATE TRIGGER crm_consent_event_written_once
    BEFORE UPDATE ON "CrmConsentEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();

-- None of the three is deleted by the application (a tenant purge, run by the
-- owning role's referential actions, removes them).
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmIntakeFormVersion", "CrmIntakeSubmission", "CrmConsentEvent" TO app_user;
        REVOKE DELETE ON "CrmIntakeFormVersion", "CrmIntakeSubmission", "CrmConsentEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P03.1a's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmIntakeForm', 'CrmIntakeFormVersion', 'CrmIntakeSubmission', 'CrmConsentEvent']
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
