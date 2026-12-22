-- Islestone module A12d: the PM module's mentions (module map; Islestone's
-- migration 20261205120200_mentions, same licensor; its owner decisions 127
-- to 131), in the `pm` schema.
--
-- 1) Prisma's DDL: `Mention`, one row per source (a comment, or the item's
--    description when `commentId` is NULL) and person, with its three
--    tenant-leading indexes and its foreign keys. The rows are the
--    authority, not the text: a mention reads as a person only when its
--    source has a row. The item, the comment and the membership cascade.
-- 2) What Prisma cannot declare: one row per source and person (two partial
--    uniques).
-- 3) The grants. An edit that drops a mention removes its row, and so does a
--    comment's delete, so `app_user` holds DELETE.
-- 4) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-mentions.test.ts).
--
-- The bell's type (PM_WORK_ITEM_MENTIONED) is in the enum since F6b.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."Mention" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "commentId" TEXT,
    "mentionedUserId" TEXT NOT NULL,
    "mentionedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mention_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Mention_tenantId_mentionedUserId_createdAt_idx" ON "pm"."Mention"("tenantId", "mentionedUserId", "createdAt");

-- CreateIndex
CREATE INDEX "Mention_tenantId_workItemId_idx" ON "pm"."Mention"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "Mention_tenantId_commentId_idx" ON "pm"."Mention"("tenantId", "commentId");

-- AddForeignKey
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- A description's mention (NULL `commentId`) is not checked by this key (MATCH SIMPLE).
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_commentId_workItemId_tenantId_fkey" FOREIGN KEY ("commentId", "workItemId", "tenantId") REFERENCES "pm"."PmComment"("id", "workItemId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
-- A removed member's mentions go with the membership, and then read as text.
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_tenantId_mentionedUserId_fkey" FOREIGN KEY ("tenantId", "mentionedUserId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare: one row per source and person ─
CREATE UNIQUE INDEX "Mention_one_per_description_person"
    ON "pm"."Mention" ("tenantId", "workItemId", "mentionedUserId") WHERE "commentId" IS NULL;
CREATE UNIQUE INDEX "Mention_one_per_comment_person"
    ON "pm"."Mention" ("tenantId", "commentId", "mentionedUserId") WHERE "commentId" IS NOT NULL;

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."Mention" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Mention']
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
