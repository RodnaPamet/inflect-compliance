-- Inflect Business P03.1a: CRM's first records. Accounts, the people at them,
-- the company identifiers they carry, leads, and an append-only timeline.
--
-- Additive only: six new tables and their enums. Nothing reads them unless a
-- workspace holds CRM, and no workspace in production does. Every reference
-- between CRM tables names the tenant as well as the row, so a row can never
-- point into another workspace.


-- CreateEnum
CREATE TYPE "CrmAccountStatus" AS ENUM ('PROSPECT', 'CUSTOMER', 'INACTIVE');

-- CreateEnum
CREATE TYPE "CrmRecordVisibility" AS ENUM ('TEAM', 'PRIVATE');

-- CreateEnum
CREATE TYPE "CrmRecordSource" AS ENUM ('MANUAL', 'FORM', 'IMPORT');

-- CreateEnum
CREATE TYPE "CrmLeadStatus" AS ENUM ('NEW', 'QUALIFIED', 'CONVERTED', 'DISQUALIFIED');

-- CreateEnum
CREATE TYPE "CrmIdentifierKind" AS ENUM ('COMPANY_NUMBER', 'VAT_NUMBER');

-- CreateEnum
CREATE TYPE "CrmTimelineKind" AS ENUM ('ACCOUNT_CREATED', 'PERSON_CREATED', 'PERSON_LINKED', 'LEAD_CREATED', 'LEAD_ASSIGNED', 'LEAD_QUALIFIED', 'LEAD_DISQUALIFIED', 'LEAD_CONVERTED', 'NOTE');

-- CreateTable
CREATE TABLE "CrmAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "status" "CrmAccountStatus" NOT NULL DEFAULT 'PROSPECT',
    "visibility" "CrmRecordVisibility" NOT NULL DEFAULT 'TEAM',
    "ownerUserId" TEXT,
    "source" "CrmRecordSource" NOT NULL DEFAULT 'MANUAL',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmPerson" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "emailAddress" TEXT,
    "emailHash" TEXT,
    "phoneNumber" TEXT,
    "phoneHash" TEXT,
    "visibility" "CrmRecordVisibility" NOT NULL DEFAULT 'TEAM',
    "ownerUserId" TEXT,
    "source" "CrmRecordSource" NOT NULL DEFAULT 'MANUAL',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmAccountPerson" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "role" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAccountPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmIdentifier" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "CrmIdentifierKind" NOT NULL,
    "jurisdiction" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" TIMESTAMP(3),
    "verifiedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmIdentifier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLead" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" "CrmLeadStatus" NOT NULL DEFAULT 'NEW',
    "source" "CrmRecordSource" NOT NULL DEFAULT 'MANUAL',
    "companyName" TEXT,
    "companyNameKey" TEXT,
    "personName" TEXT,
    "personNameKey" TEXT,
    "emailAddress" TEXT,
    "emailHash" TEXT,
    "phoneNumber" TEXT,
    "phoneHash" TEXT,
    "companyNumber" TEXT,
    "companyJurisdiction" TEXT,
    "enquiry" TEXT,
    "ownerUserId" TEXT,
    "assignedAt" TIMESTAMP(3),
    "submissionKey" TEXT,
    "disqualifiedReason" TEXT,
    "convertedAccountId" TEXT,
    "convertedPersonId" TEXT,
    "convertedAt" TIMESTAMP(3),
    "convertedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTimelineEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "CrmTimelineKind" NOT NULL,
    "accountId" TEXT,
    "personId" TEXT,
    "leadId" TEXT,
    "actorUserId" TEXT,
    "body" TEXT,
    "dataJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTimelineEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmAccount_tenantId_status_updatedAt_idx" ON "CrmAccount"("tenantId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmAccount_tenantId_updatedAt_idx" ON "CrmAccount"("tenantId", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmAccount_tenantId_nameKey_idx" ON "CrmAccount"("tenantId", "nameKey");

-- CreateIndex
CREATE INDEX "CrmAccount_tenantId_ownerUserId_idx" ON "CrmAccount"("tenantId", "ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccount_tenantId_id_key" ON "CrmAccount"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmPerson_tenantId_nameKey_idx" ON "CrmPerson"("tenantId", "nameKey");

-- CreateIndex
CREATE INDEX "CrmPerson_tenantId_updatedAt_idx" ON "CrmPerson"("tenantId", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmPerson_tenantId_emailHash_idx" ON "CrmPerson"("tenantId", "emailHash");

-- CreateIndex
CREATE INDEX "CrmPerson_tenantId_phoneHash_idx" ON "CrmPerson"("tenantId", "phoneHash");

-- CreateIndex
CREATE INDEX "CrmPerson_tenantId_ownerUserId_idx" ON "CrmPerson"("tenantId", "ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmPerson_tenantId_id_key" ON "CrmPerson"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmAccountPerson_tenantId_personId_idx" ON "CrmAccountPerson"("tenantId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountPerson_tenantId_accountId_personId_key" ON "CrmAccountPerson"("tenantId", "accountId", "personId");

-- CreateIndex
CREATE INDEX "CrmIdentifier_tenantId_kind_jurisdiction_value_idx" ON "CrmIdentifier"("tenantId", "kind", "jurisdiction", "value");

-- CreateIndex
CREATE UNIQUE INDEX "CrmIdentifier_tenantId_accountId_kind_jurisdiction_value_key" ON "CrmIdentifier"("tenantId", "accountId", "kind", "jurisdiction", "value");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_status_createdAt_idx" ON "CrmLead"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_createdAt_idx" ON "CrmLead"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_ownerUserId_status_idx" ON "CrmLead"("tenantId", "ownerUserId", "status");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_convertedAccountId_idx" ON "CrmLead"("tenantId", "convertedAccountId");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_convertedPersonId_idx" ON "CrmLead"("tenantId", "convertedPersonId");

-- CreateIndex
CREATE INDEX "CrmLead_tenantId_emailHash_idx" ON "CrmLead"("tenantId", "emailHash");

-- CreateIndex
CREATE UNIQUE INDEX "CrmLead_tenantId_id_key" ON "CrmLead"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmLead_tenantId_submissionKey_key" ON "CrmLead"("tenantId", "submissionKey");

-- CreateIndex
CREATE INDEX "CrmTimelineEvent_tenantId_accountId_createdAt_idx" ON "CrmTimelineEvent"("tenantId", "accountId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmTimelineEvent_tenantId_personId_createdAt_idx" ON "CrmTimelineEvent"("tenantId", "personId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmTimelineEvent_tenantId_leadId_createdAt_idx" ON "CrmTimelineEvent"("tenantId", "leadId", "createdAt");

-- AddForeignKey
ALTER TABLE "CrmAccount" ADD CONSTRAINT "CrmAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmPerson" ADD CONSTRAINT "CrmPerson_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountPerson" ADD CONSTRAINT "CrmAccountPerson_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountPerson" ADD CONSTRAINT "CrmAccountPerson_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountPerson" ADD CONSTRAINT "CrmAccountPerson_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIdentifier" ADD CONSTRAINT "CrmIdentifier_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmIdentifier" ADD CONSTRAINT "CrmIdentifier_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_tenantId_convertedAccountId_fkey" FOREIGN KEY ("tenantId", "convertedAccountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_tenantId_convertedPersonId_fkey" FOREIGN KEY ("tenantId", "convertedPersonId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTimelineEvent" ADD CONSTRAINT "CrmTimelineEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTimelineEvent" ADD CONSTRAINT "CrmTimelineEvent_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTimelineEvent" ADD CONSTRAINT "CrmTimelineEvent_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTimelineEvent" ADD CONSTRAINT "CrmTimelineEvent_tenantId_leadId_fkey" FOREIGN KEY ("tenantId", "leadId") REFERENCES "CrmLead"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "CrmAccount" ADD CONSTRAINT "CrmAccount_version_positive" CHECK ("version" >= 1);
ALTER TABLE "CrmPerson" ADD CONSTRAINT "CrmPerson_version_positive" CHECK ("version" >= 1);
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_version_positive" CHECK ("version" >= 1);

-- A hash exactly when its value: a phone or an address is matched by its hash only.
ALTER TABLE "CrmPerson" ADD CONSTRAINT "CrmPerson_email_hash_with_address"
    CHECK (("emailAddress" IS NULL) = ("emailHash" IS NULL));
ALTER TABLE "CrmPerson" ADD CONSTRAINT "CrmPerson_phone_hash_with_number"
    CHECK (("phoneNumber" IS NULL) = ("phoneHash" IS NULL));
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_email_hash_with_address"
    CHECK (("emailAddress" IS NULL) = ("emailHash" IS NULL));
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_phone_hash_with_number"
    CHECK (("phoneNumber" IS NULL) = ("phoneHash" IS NULL));

-- A jurisdiction is two upper-case letters; a verified identifier says when.
ALTER TABLE "CrmIdentifier" ADD CONSTRAINT "CrmIdentifier_jurisdiction_shape"
    CHECK ("jurisdiction" ~ '^[A-Z]{2}$');
ALTER TABLE "CrmIdentifier" ADD CONSTRAINT "CrmIdentifier_value_present"
    CHECK (length("value") > 0);
ALTER TABLE "CrmIdentifier" ADD CONSTRAINT "CrmIdentifier_verified_when"
    CHECK ("verified" = ("verifiedAt" IS NOT NULL));
-- An exact match on a verified identifier is unique per workspace, kind and
-- jurisdiction. Two workspaces may hold the same company; one workspace holds
-- it once. Unverified claims may repeat.
CREATE UNIQUE INDEX "CrmIdentifier_verified_unique"
    ON "CrmIdentifier"("tenantId", "kind", "jurisdiction", "value") WHERE "verified";

-- A lead's state and its fields agree: an owner exactly when assigned, a
-- reason code exactly when disqualified, one conversion result exactly when
-- converted, a claimed company number only with its jurisdiction.
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_assigned_when"
    CHECK (("ownerUserId" IS NULL) = ("assignedAt" IS NULL));
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_disqualified_reason"
    CHECK (("status" = 'DISQUALIFIED') = ("disqualifiedReason" IS NOT NULL));
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_converted_result"
    CHECK (
        ("status" = 'CONVERTED') = ("convertedAccountId" IS NOT NULL)
        AND ("convertedAccountId" IS NULL) = ("convertedAt" IS NULL)
        AND ("convertedAccountId" IS NULL) = ("convertedByUserId" IS NULL)
        AND ("convertedPersonId" IS NULL OR "convertedAccountId" IS NOT NULL)
    );
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_company_number_jurisdiction"
    CHECK (("companyNumber" IS NULL) = ("companyJurisdiction" IS NULL)
           AND ("companyJurisdiction" IS NULL OR "companyJurisdiction" ~ '^[A-Z]{2}$'));

-- A conversion is final: once CONVERTED, the status and the result never
-- change, for every writer. Other columns (the owner, an encrypted value's
-- re-wrap by a key-rotation sweep) may still move.
CREATE OR REPLACE FUNCTION crm_lead_conversion_final() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" = 'CONVERTED' AND (
           NEW."status" IS DISTINCT FROM OLD."status"
        OR NEW."convertedAccountId" IS DISTINCT FROM OLD."convertedAccountId"
        OR NEW."convertedPersonId" IS DISTINCT FROM OLD."convertedPersonId"
        OR NEW."convertedAt" IS DISTINCT FROM OLD."convertedAt"
        OR NEW."convertedByUserId" IS DISTINCT FROM OLD."convertedByUserId") THEN
        RAISE EXCEPTION 'CRM_LEAD_CONVERSION_FINAL: a converted lead keeps its one result';
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_TENANT_FIXED: a CRM row never changes workspace';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_lead_conversion_final ON "CrmLead";
CREATE TRIGGER crm_lead_conversion_final
    BEFORE UPDATE ON "CrmLead"
    FOR EACH ROW EXECUTE FUNCTION crm_lead_conversion_final();

-- A timeline entry says something about at least one record, and a lead is
-- recorded converted once.
ALTER TABLE "CrmTimelineEvent" ADD CONSTRAINT "CrmTimelineEvent_about_something"
    CHECK ("accountId" IS NOT NULL OR "personId" IS NOT NULL OR "leadId" IS NOT NULL);
CREATE UNIQUE INDEX "CrmTimelineEvent_one_conversion_per_lead"
    ON "CrmTimelineEvent"("tenantId", "leadId") WHERE "kind" = 'LEAD_CONVERTED';

-- The timeline is append only. The one admitted update is a key-rotation
-- sweep re-wrapping a note's ciphertext (ciphertext in, `v2:` ciphertext out,
-- every other column unchanged).
CREATE OR REPLACE FUNCTION crm_timeline_event_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."kind" IS DISTINCT FROM OLD."kind"
       OR NEW."accountId" IS DISTINCT FROM OLD."accountId"
       OR NEW."personId" IS DISTINCT FROM OLD."personId"
       OR NEW."leadId" IS DISTINCT FROM OLD."leadId"
       OR NEW."actorUserId" IS DISTINCT FROM OLD."actorUserId"
       OR NEW."dataJson" IS DISTINCT FROM OLD."dataJson"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_TIMELINE_APPEND_ONLY: a timeline entry is never changed';
    END IF;
    IF NEW."body" IS DISTINCT FROM OLD."body" AND NOT (
           OLD."body" ~ '^v[12]:' AND NEW."body" ~ '^v2:') THEN
        RAISE EXCEPTION 'CRM_TIMELINE_APPEND_ONLY: a timeline entry is never changed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_timeline_event_append_only ON "CrmTimelineEvent";
CREATE TRIGGER crm_timeline_event_append_only
    BEFORE UPDATE ON "CrmTimelineEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_timeline_event_append_only();

-- The timeline is never deleted by the application (a tenant purge or an
-- account's cascade, run by the owning role's referential actions, remove it).
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmTimelineEvent" TO app_user;
        REVOKE DELETE ON "CrmTimelineEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation as on every tenant table, and CRM's own RESTRICTIVE policy:
-- a row is read or written only by a transaction whose context holds CRM
-- (`app.held_modules`, bound by runInTenantContext from ctx.heldModules).
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmAccount', 'CrmPerson', 'CrmAccountPerson', 'CrmIdentifier', 'CrmLead', 'CrmTimelineEvent']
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
