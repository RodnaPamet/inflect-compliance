-- Islestone module A12g: recipient lists (module map; Islestone's migration
-- 20261206120000_recipient_lists, same licensor; its owner decisions 79 and
-- 138 to 142), in the `pm` schema.
--
-- 1) Prisma's DDL: `RecipientList`, the workspace's (`projectId` NULL) or one
--    project's; `RecipientListMember`, its people (the membership cascades, so
--    a removed member leaves every list); and `ProjectIntake.recipientListId`,
--    the one list a project's intake may name beside its notify list. A
--    cascade that removes the list clears that pointer only: `tenantId` is NOT
--    NULL and keeps its value.
-- 2) What Prisma cannot declare: one name per scope (two partial uniques,
--    archived lists included, so a restore never collides) and the lengths.
-- 3) The grants. A list is archived and restored, never deleted (decision
--    141): `app_user` holds no DELETE on it. Its people are replaced.
-- 4) Row-level security with the module-visibility policy.
-- Nothing the previous release writes is refused: `ProjectIntake` gains a
-- nullable column it never names. Each construct has a catalogue test
-- (tests/integration/pm-recipient-lists.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- AlterTable
ALTER TABLE "pm"."ProjectIntake" ADD COLUMN     "recipientListId" TEXT;

-- CreateTable
CREATE TABLE "pm"."RecipientList" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecipientList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."RecipientListMember" (
    "tenantId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecipientListMember_pkey" PRIMARY KEY ("listId","userId")
);

-- CreateIndex
CREATE INDEX "RecipientList_tenantId_projectId_archivedAt_idx" ON "pm"."RecipientList"("tenantId", "projectId", "archivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecipientList_id_tenantId_key" ON "pm"."RecipientList"("id", "tenantId");

-- CreateIndex
CREATE INDEX "RecipientListMember_tenantId_listId_idx" ON "pm"."RecipientListMember"("tenantId", "listId");

-- CreateIndex
CREATE INDEX "RecipientListMember_tenantId_userId_idx" ON "pm"."RecipientListMember"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "ProjectIntake_tenantId_recipientListId_idx" ON "pm"."ProjectIntake"("tenantId", "recipientListId");

-- AddForeignKey
ALTER TABLE "pm"."ProjectIntake" ADD CONSTRAINT "ProjectIntake_recipientListId_tenantId_fkey" FOREIGN KEY ("recipientListId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE SET NULL ("recipientListId") ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "pm"."RecipientList" ADD CONSTRAINT "RecipientList_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."RecipientList" ADD CONSTRAINT "RecipientList_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."RecipientListMember" ADD CONSTRAINT "RecipientListMember_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."RecipientListMember" ADD CONSTRAINT "RecipientListMember_listId_tenantId_fkey" FOREIGN KEY ("listId", "tenantId") REFERENCES "pm"."RecipientList"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."RecipientListMember" ADD CONSTRAINT "RecipientListMember_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
CREATE UNIQUE INDEX "RecipientList_workspace_name"
    ON "pm"."RecipientList" ("tenantId", "name") WHERE "projectId" IS NULL;
CREATE UNIQUE INDEX "RecipientList_project_name"
    ON "pm"."RecipientList" ("tenantId", "projectId", "name") WHERE "projectId" IS NOT NULL;

ALTER TABLE "pm"."RecipientList"
    ADD CONSTRAINT "RecipientList_name_length" CHECK (char_length("name") BETWEEN 1 AND 80),
    ADD CONSTRAINT "RecipientList_description_length" CHECK ("description" IS NULL OR char_length("description") <= 500);

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant DELETE.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."RecipientList" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."RecipientList" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."RecipientListMember" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['RecipientList', 'RecipientListMember']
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
