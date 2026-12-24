-- Islestone module A13b: a work item type's default review steps, and whether
-- its review must finish before Done (module map; Islestone's migration
-- 20261209120000_type_review_steps, same licensor; its ADR 0009 sections 14
-- and 15 and owner decisions 149 and 159), in the `pm` schema.
--
-- 1) Prisma's DDL: `WorkItemType.reviewRequiredForDone` and two tenant
--    tables, the type's default steps and whom each names.
-- 2) The CHECKs on a step's name, days and position.
-- 3) Grants and row-level security with the module-visibility policy. A
--    type's defaults are replaced as a whole, so `app_user` holds DELETE.
--
-- Left out: a default step that names a recipient list (Islestone's
-- `recipientListId` and its "exactly one" CHECK), which comes with the lists
-- (A12g): `userId` is NOT NULL until then.

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────

-- AlterTable
ALTER TABLE "pm"."WorkItemType" ADD COLUMN     "reviewRequiredForDone" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "pm"."WorkItemTypeReviewStep" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "pm"."ReviewStepMode" NOT NULL DEFAULT 'ALL',
    "dueInWorkingDays" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemTypeReviewStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."WorkItemTypeReviewStepReviewer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkItemTypeReviewStepReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkItemTypeReviewStep_tenantId_typeId_idx" ON "pm"."WorkItemTypeReviewStep"("tenantId", "typeId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTypeReviewStep_id_tenantId_key" ON "pm"."WorkItemTypeReviewStep"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTypeReviewStep_typeId_position_key" ON "pm"."WorkItemTypeReviewStep"("typeId", "position");

-- CreateIndex
CREATE INDEX "WorkItemTypeReviewStepReviewer_tenantId_stepId_idx" ON "pm"."WorkItemTypeReviewStepReviewer"("tenantId", "stepId");

-- CreateIndex
CREATE INDEX "WorkItemTypeReviewStepReviewer_tenantId_userId_idx" ON "pm"."WorkItemTypeReviewStepReviewer"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkItemTypeReviewStepReviewer_stepId_userId_key" ON "pm"."WorkItemTypeReviewStepReviewer"("stepId", "userId");

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStep" ADD CONSTRAINT "WorkItemTypeReviewStep_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStep" ADD CONSTRAINT "WorkItemTypeReviewStep_typeId_tenantId_fkey" FOREIGN KEY ("typeId", "tenantId") REFERENCES "pm"."WorkItemType"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD CONSTRAINT "WorkItemTypeReviewStepReviewer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD CONSTRAINT "WorkItemTypeReviewStepReviewer_stepId_tenantId_fkey" FOREIGN KEY ("stepId", "tenantId") REFERENCES "pm"."WorkItemTypeReviewStep"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."WorkItemTypeReviewStepReviewer" ADD CONSTRAINT "WorkItemTypeReviewStepReviewer_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "public"."TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

ALTER TABLE "pm"."WorkItemTypeReviewStep" ADD CONSTRAINT "WorkItemTypeReviewStep_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 120);
ALTER TABLE "pm"."WorkItemTypeReviewStep" ADD CONSTRAINT "WorkItemTypeReviewStep_due_in_working_days"
    CHECK ("dueInWorkingDays" BETWEEN 1 AND 60);
ALTER TABLE "pm"."WorkItemTypeReviewStep" ADD CONSTRAINT "WorkItemTypeReviewStep_position_positive" CHECK ("position" >= 1);

-- ─── 3) Grants and row-level security ─────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WorkItemTypeReviewStep", "pm"."WorkItemTypeReviewStepReviewer" TO app_user;
    END IF;
END
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['WorkItemTypeReviewStep', 'WorkItemTypeReviewStepReviewer']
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
