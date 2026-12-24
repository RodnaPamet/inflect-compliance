-- Islestone module A8: the PM module's intake (module map; Islestone's
-- sub-phase 2.6a, same licensor; its owner decisions 85 to 99), in the `pm`
-- schema.
--
-- 1) Prisma's DDL for the four enums, ProjectIntake, IntakeNotifyMember,
--    IntakeForm and IntakeRequest.
-- 2) The CHECKs that keep a request's status and its columns in step, and
--    the caps of a form and a request.
-- 3) The grants: no DELETE on a project's intake or a form (turned off or
--    archived, never deleted; a project's or a workspace's cascade removes
--    them).
-- 4) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-intake.test.ts).
--
-- IntakeRequest.requestBody, .answersJson, .declineExplanation and
-- .internalRemark are encrypted under the workspace key by the application
-- (src/lib/security/encrypted-fields.ts); the database sees ciphertext.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."IntakeChannel" AS ENUM ('INTERNAL_FORM', 'PUBLIC_FORM', 'EMAIL');

-- CreateEnum
CREATE TYPE "pm"."IntakeFormAccess" AS ENUM ('MEMBERS', 'PUBLIC');

-- CreateEnum
CREATE TYPE "pm"."IntakeRequestStatus" AS ENUM ('PENDING', 'SNOOZED', 'ACCEPTED', 'DECLINED', 'MERGED');

-- CreateEnum
CREATE TYPE "pm"."IntakeDeclineReason" AS ENUM ('NOT_PLANNED', 'OUT_OF_SCOPE', 'SPAM', 'OTHER');

-- CreateTable
CREATE TABLE "pm"."ProjectIntake" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectIntake_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."IntakeNotifyMember" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntakeNotifyMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "pm"."IntakeForm" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "access" "pm"."IntakeFormAccess" NOT NULL DEFAULT 'MEMBERS',
    "publicId" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "definitionJson" JSONB NOT NULL,
    "definitionVersion" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "dailyCap" INTEGER NOT NULL DEFAULT 200,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntakeForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."IntakeRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "channel" "pm"."IntakeChannel" NOT NULL,
    "formId" TEXT,
    "formDefinitionVersion" INTEGER,
    "status" "pm"."IntakeRequestStatus" NOT NULL DEFAULT 'PENDING',
    "title" TEXT NOT NULL,
    "requestBody" TEXT,
    "answersJson" TEXT,
    "requesterUserId" TEXT,
    "snoozedUntil" DATE,
    "snoozedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "declineReason" "pm"."IntakeDeclineReason",
    "declineExplanation" TEXT,
    "internalRemark" TEXT,
    "workItemId" TEXT,
    "mergedIntoWorkItemId" TEXT,
    "mergedIntoRequestId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntakeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectIntake_tenantId_projectId_idx" ON "pm"."ProjectIntake"("tenantId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectIntake_projectId_tenantId_key" ON "pm"."ProjectIntake"("projectId", "tenantId");

-- CreateIndex
CREATE INDEX "IntakeNotifyMember_tenantId_userId_idx" ON "pm"."IntakeNotifyMember"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "IntakeNotifyMember_tenantId_projectId_idx" ON "pm"."IntakeNotifyMember"("tenantId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeForm_publicId_key" ON "pm"."IntakeForm"("publicId");

-- CreateIndex
CREATE INDEX "IntakeForm_tenantId_projectId_archivedAt_idx" ON "pm"."IntakeForm"("tenantId", "projectId", "archivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeForm_id_tenantId_key" ON "pm"."IntakeForm"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeForm_tenantId_projectId_name_key" ON "pm"."IntakeForm"("tenantId", "projectId", "name");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_projectId_status_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "projectId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_status_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_status_snoozedUntil_idx" ON "pm"."IntakeRequest"("tenantId", "status", "snoozedUntil");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_status_decidedAt_idx" ON "pm"."IntakeRequest"("tenantId", "status", "decidedAt");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_formId_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "formId", "createdAt");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_requesterUserId_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "requesterUserId", "createdAt");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_workItemId_idx" ON "pm"."IntakeRequest"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_mergedIntoWorkItemId_idx" ON "pm"."IntakeRequest"("tenantId", "mergedIntoWorkItemId");

-- CreateIndex
CREATE INDEX "IntakeRequest_tenantId_mergedIntoRequestId_idx" ON "pm"."IntakeRequest"("tenantId", "mergedIntoRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeRequest_id_tenantId_key" ON "pm"."IntakeRequest"("id", "tenantId");

-- AddForeignKey
ALTER TABLE "pm"."ProjectIntake" ADD CONSTRAINT "ProjectIntake_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ProjectIntake" ADD CONSTRAINT "ProjectIntake_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeNotifyMember" ADD CONSTRAINT "IntakeNotifyMember_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeNotifyMember" ADD CONSTRAINT "IntakeNotifyMember_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeNotifyMember" ADD CONSTRAINT "IntakeNotifyMember_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeForm" ADD CONSTRAINT "IntakeForm_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeForm" ADD CONSTRAINT "IntakeForm_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_formId_tenantId_fkey" FOREIGN KEY ("formId", "tenantId") REFERENCES "pm"."IntakeForm"("id", "tenantId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
--
-- The usecases write each status with exactly these columns; the CHECKs make
-- any other shape unstorable. The merge and accept targets are plain columns
-- (the item or request may be purged while this row is kept), so the CHECKs
-- never meet a nulled foreign key.

ALTER TABLE "pm"."IntakeForm" ADD CONSTRAINT "IntakeForm_name_length" CHECK (char_length("name") BETWEEN 1 AND 100);
ALTER TABLE "pm"."IntakeForm" ADD CONSTRAINT "IntakeForm_daily_cap_range" CHECK ("dailyCap" BETWEEN 1 AND 5000);

ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_title_length" CHECK (char_length("title") BETWEEN 1 AND 200);
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_internal_has_requester"
    CHECK ("channel" <> 'INTERNAL_FORM' OR "requesterUserId" IS NOT NULL);
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_decided_when_decided"
    CHECK (("status" IN ('ACCEPTED', 'DECLINED', 'MERGED')) = ("decidedAt" IS NOT NULL));
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_snoozed_has_date"
    CHECK (("status" = 'SNOOZED') = ("snoozedUntil" IS NOT NULL));
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_declined_has_reason"
    CHECK (("status" = 'DECLINED') = ("declineReason" IS NOT NULL));
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_accepted_has_item"
    CHECK (("status" = 'ACCEPTED') = ("workItemId" IS NOT NULL));
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_merged_has_one_target"
    CHECK (
        CASE WHEN "status" = 'MERGED'
            THEN ("mergedIntoWorkItemId" IS NOT NULL) <> ("mergedIntoRequestId" IS NOT NULL)
            ELSE "mergedIntoWorkItemId" IS NULL AND "mergedIntoRequestId" IS NULL
        END
    );
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_not_merged_into_itself"
    CHECK ("mergedIntoRequestId" IS NULL OR "mergedIntoRequestId" <> "id");

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."IntakeRequest", "pm"."IntakeNotifyMember" TO app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."ProjectIntake", "pm"."IntakeForm" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ProjectIntake', 'IntakeNotifyMember', 'IntakeForm', 'IntakeRequest']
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
