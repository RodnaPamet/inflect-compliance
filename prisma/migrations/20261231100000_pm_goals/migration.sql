-- Islestone module A16: goals and initiatives, a project's initiative and an
-- item's direct goal (module map; Islestone's sub-phase 3.2, migrations
-- `20261215120000_goals_and_initiatives`, `20261215120100_project_initiative_and_item_goal`
-- and `20261216120000_work_item_progress_index`, same licensor; its ADR 0002
-- §2 and §17 and owner decisions 205 to 224), in the `pm` schema.
--
-- 1) Prisma's DDL: the three enums (`PmInitiativeStatus`, because this
--    repository holds an `InitiativeStatus`), Goal and Initiative, and the two
--    nullable columns `Project.initiativeId` and `WorkItem.goalId`.
-- 2) The four links, edited by hand: `ON DELETE SET NULL` on the link column
--    alone. Only the purge deletes a goal or an initiative (decision 219), and
--    the database clears the link without touching `tenantId`.
-- 3) The CHECKs: the lengths, archive only while Completed or Cancelled
--    (decision 218), a delete group whole, a goal never its own parent.
-- 4) The partial index a goal's and an initiative's progress reads.
-- 5) The grants: DELETE for the purge alone.
-- 6) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-goals.test.ts).
--
-- Goal.description and Initiative.description are encrypted under the
-- workspace key by the application (src/lib/security/encrypted-fields.ts). The
-- transition record's trigger does not watch `goalId`: naming a goal, and the
-- purge's unlink, record no transition. The field-set CHECK takes `goal` with
-- the item's own goal (A16b).
--
-- Additive: the previous image reads none of it.

-- ─── 1) Prisma's DDL ──────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "pm"."Health" AS ENUM ('ON_TRACK', 'AT_RISK', 'OFF_TRACK', 'COMPLETED');

-- CreateEnum
CREATE TYPE "pm"."GoalStatus" AS ENUM ('PLANNED', 'STARTED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "pm"."PmInitiativeStatus" AS ENUM ('PLANNED', 'STARTED', 'COMPLETED', 'CANCELLED');

-- AlterTable
ALTER TABLE "pm"."Project" ADD COLUMN     "initiativeId" TEXT;

-- AlterTable
ALTER TABLE "pm"."WorkItem" ADD COLUMN     "goalId" TEXT;

-- CreateTable
CREATE TABLE "pm"."Goal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "parentId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "pm"."GoalStatus" NOT NULL DEFAULT 'PLANNED',
    "dueDate" DATE,
    "leadUserId" TEXT,
    "health" "pm"."Health",
    "healthSetAt" TIMESTAMP(3),
    "healthSetByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "archivedByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "deletionId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Goal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."Initiative" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "goalId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "pm"."PmInitiativeStatus" NOT NULL DEFAULT 'PLANNED',
    "dueDate" DATE,
    "leadUserId" TEXT,
    "health" "pm"."Health",
    "healthSetAt" TIMESTAMP(3),
    "healthSetByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "archivedByUserId" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,
    "deletionId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Initiative_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Goal_tenantId_parentId_idx" ON "pm"."Goal"("tenantId", "parentId");

-- CreateIndex
CREATE INDEX "Goal_tenantId_leadUserId_idx" ON "pm"."Goal"("tenantId", "leadUserId");

-- CreateIndex
CREATE INDEX "Goal_tenantId_deletedAt_archivedAt_status_idx" ON "pm"."Goal"("tenantId", "deletedAt", "archivedAt", "status");

-- CreateIndex
CREATE INDEX "Goal_tenantId_deletionId_idx" ON "pm"."Goal"("tenantId", "deletionId");

-- CreateIndex
CREATE UNIQUE INDEX "Goal_id_tenantId_key" ON "pm"."Goal"("id", "tenantId");

-- CreateIndex
CREATE INDEX "Initiative_tenantId_goalId_idx" ON "pm"."Initiative"("tenantId", "goalId");

-- CreateIndex
CREATE INDEX "Initiative_tenantId_leadUserId_idx" ON "pm"."Initiative"("tenantId", "leadUserId");

-- CreateIndex
CREATE INDEX "Initiative_tenantId_deletedAt_archivedAt_status_idx" ON "pm"."Initiative"("tenantId", "deletedAt", "archivedAt", "status");

-- CreateIndex
CREATE INDEX "Initiative_tenantId_deletionId_idx" ON "pm"."Initiative"("tenantId", "deletionId");

-- CreateIndex
CREATE UNIQUE INDEX "Initiative_id_tenantId_key" ON "pm"."Initiative"("id", "tenantId");

-- CreateIndex
CREATE INDEX "Project_tenantId_initiativeId_idx" ON "pm"."Project"("tenantId", "initiativeId");

-- CreateIndex
CREATE INDEX "WorkItem_tenantId_goalId_stateCategory_idx" ON "pm"."WorkItem"("tenantId", "goalId", "stateCategory");

-- AddForeignKey
ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_tenantId_leadUserId_fkey" FOREIGN KEY ("tenantId", "leadUserId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_tenantId_leadUserId_fkey" FOREIGN KEY ("tenantId", "leadUserId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── 2) The four links, column-scoped ─────────────────────────────

ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_parentId_tenantId_fkey" FOREIGN KEY ("parentId", "tenantId") REFERENCES "pm"."Goal"("id", "tenantId") ON DELETE SET NULL ("parentId") ON UPDATE NO ACTION;

ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_goalId_tenantId_fkey" FOREIGN KEY ("goalId", "tenantId") REFERENCES "pm"."Goal"("id", "tenantId") ON DELETE SET NULL ("goalId") ON UPDATE NO ACTION;

ALTER TABLE "pm"."Project" ADD CONSTRAINT "Project_initiativeId_tenantId_fkey" FOREIGN KEY ("initiativeId", "tenantId") REFERENCES "pm"."Initiative"("id", "tenantId") ON DELETE SET NULL ("initiativeId") ON UPDATE NO ACTION;

ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_goalId_tenantId_fkey" FOREIGN KEY ("goalId", "tenantId") REFERENCES "pm"."Goal"("id", "tenantId") ON DELETE SET NULL ("goalId") ON UPDATE NO ACTION;

-- ─── 3) CHECKs ────────────────────────────────────────────────────

ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_title_length"
    CHECK (char_length("title") BETWEEN 1 AND 200);
ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_name_length"
    CHECK (char_length("name") BETWEEN 1 AND 120);
-- Archive keeps a finished goal or initiative whole and hidden.
ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_archived_finished_only"
    CHECK ("archivedAt" IS NULL OR "status" IN ('COMPLETED', 'CANCELLED'));
ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_archived_finished_only"
    CHECK ("archivedAt" IS NULL OR "status" IN ('COMPLETED', 'CANCELLED'));
-- One group per delete: both or neither.
ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_deletion_group"
    CHECK (("deletedAt" IS NULL) = ("deletionId" IS NULL));
ALTER TABLE "pm"."Initiative" ADD CONSTRAINT "Initiative_deletion_group"
    CHECK (("deletedAt" IS NULL) = ("deletionId" IS NULL));
ALTER TABLE "pm"."Goal" ADD CONSTRAINT "Goal_not_own_parent"
    CHECK ("parentId" IS NULL OR "parentId" <> "id");

-- ─── 4) The project path of progress ──────────────────────────────
--
-- Partial, and only in SQL (Prisma cannot declare the predicate): the progress
-- count names both predicates and no other read implies them, so no other plan
-- moves to it. Islestone measured the plain index pulling the list by key, the
-- templates' open items and a purged project's read off theirs.
CREATE INDEX "WorkItem_progress_project_path" ON "pm"."WorkItem" ("tenantId", "projectId", "stateCategory")
    WHERE "deletedAt" IS NULL AND "stateCategory" <> 'CANCELLED';

-- ─── 5) Grants ────────────────────────────────────────────────────
-- DELETE: used by the purge alone (decision 219); the usecases soft-delete.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Goal" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Initiative" TO app_user;
    END IF;
END
$$;

-- ─── 6) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Goal', 'Initiative']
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
