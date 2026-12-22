-- Islestone module A26a: mentions, embeds and links in the PM module's pages
-- (module map; Islestone's sub-phase 4.1c, migration
-- `20270104120200_page_mentions_and_watchers`, same licensor; its owner
-- decisions 353, 354 and 364, ADR 0015 §6 and §11), in the `pm` schema.
--
-- 1) `Mention` takes a second parent: `workItemId` nullable, `pageId` added,
--    cascading; exactly one parent by CHECK; one row per page body and person.
-- 2) `PageWatcher` and `PageItemMention`: Prisma's DDL.
-- 3) The members' notification choices: "at once" is offered for a page
--    mention (`PM_PAGE_MENTIONED`, in the enum since P9), so the CHECK is made
--    again with it. The client-safe list is
--    `src/lib/modules/pm/notification-preferences.ts`, held equal to the newest
--    migration that writes this CHECK (tests/unit/pm/notification-preferences.test.ts).
-- 4) The creator of every live page, while still an ACTIVE member, watches it
--    (decision 364: "the creator watches", for pages made before this).
-- 5) The grants, and row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-page-mentions.test.ts).
--
-- Islestone's `Notification.pageId` has no counterpart: a bell is Platform's
-- row (owner decision 812) and names its page in its key.
--
-- The previous image keeps working: every read of `Mention` it makes names a
-- work item or an item's comment, so a page's row never meets its code; it
-- never reads the new tables or column, and the CHECK only widens.

-- ─── 1) Mention: a work item or a page ────────────────────────────
ALTER TABLE "pm"."Mention" ADD COLUMN "pageId" TEXT,
ALTER COLUMN "workItemId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Mention_tenantId_pageId_idx" ON "pm"."Mention"("tenantId", "pageId");

-- AddForeignKey
ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."Mention" ADD CONSTRAINT "Mention_one_parent"
    CHECK (("workItemId" IS NULL) <> ("pageId" IS NULL));
-- The description's partial unique already holds the items' rows: a page's
-- row has no `workItemId`, so it never collides there.
CREATE UNIQUE INDEX "Mention_one_per_page_person"
    ON "pm"."Mention" ("tenantId", "pageId", "mentionedUserId") WHERE "pageId" IS NOT NULL AND "commentId" IS NULL;

-- ─── 2) PageWatcher and PageItemMention ───────────────────────────
-- CreateTable
CREATE TABLE "pm"."PageWatcher" (
    "tenantId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageWatcher_pkey" PRIMARY KEY ("tenantId","pageId","userId")
);

-- CreateTable
CREATE TABLE "pm"."PageItemMention" (
    "tenantId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageItemMention_pkey" PRIMARY KEY ("tenantId","pageId","workItemId")
);

-- CreateIndex
CREATE INDEX "PageWatcher_tenantId_userId_idx" ON "pm"."PageWatcher"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "PageItemMention_tenantId_workItemId_idx" ON "pm"."PageItemMention"("tenantId", "workItemId");

-- AddForeignKey
ALTER TABLE "pm"."PageWatcher" ADD CONSTRAINT "PageWatcher_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageWatcher" ADD CONSTRAINT "PageWatcher_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageWatcher" ADD CONSTRAINT "PageWatcher_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageItemMention" ADD CONSTRAINT "PageItemMention_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageItemMention" ADD CONSTRAINT "PageItemMention_pageId_tenantId_fkey" FOREIGN KEY ("pageId", "tenantId") REFERENCES "pm"."Page"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."PageItemMention" ADD CONSTRAINT "PageItemMention_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 3) "At once" for a page mention ──────────────────────────────
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED'));

-- ─── 4) The creators watch their live pages ───────────────────────
INSERT INTO "pm"."PageWatcher" ("tenantId", "pageId", "userId")
SELECT p."tenantId", p."id", p."createdByUserId"
  FROM "pm"."Page" p
  JOIN "TenantMembership" m ON m."tenantId" = p."tenantId" AND m."userId" = p."createdByUserId" AND m."status" = 'ACTIVE'
 WHERE p."deletedAt" IS NULL
ON CONFLICT DO NOTHING;

-- ─── 5) Grants and row-level security ─────────────────────────────
--
-- No UPDATE: a row is written, or deleted, never changed.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, DELETE ON "pm"."PageWatcher", "pm"."PageItemMention" TO app_user;
    END IF;
END
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['PageWatcher', 'PageItemMention']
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
