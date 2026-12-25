-- Islestone module A38a: comment by email (module map; Islestone's
-- 20270125120300_comment_email and 20270125120400_comment_email_pending_index,
-- same licensor; its owner decisions 714 to 717 and 758), in the `pm` schema.
--
-- 1) Prisma's DDL: a member's reply address for one item (its token's hash
--    global, found before any workspace is known), and the replies received (the
--    provider's two ids global, so a repeat delivery is a no-op). The address
--    goes with the membership and the item; a purged one clears only
--    `addressId` on its replies, which Prisma cannot say.
-- 2) The sweep's partial index.
-- 3) The CHECKs.
-- 4) The preference CHECKs, with the two new types.
-- 5) Grants, with DELETE for the purge.
-- 6) Row-level security with the module-visibility policy.
-- Each construct has a catalogue test (tests/integration/pm-comment-email.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

CREATE TYPE "pm"."InboundCommentEmailStatus" AS ENUM ('PENDING', 'PROCESSED', 'DROPPED', 'FAILED');

CREATE TABLE "pm"."EmailCommentAddress" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "EmailCommentAddress_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."InboundCommentEmail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "addressId" TEXT,
    "userId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "svixId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "status" "pm"."InboundCommentEmailStatus" NOT NULL DEFAULT 'PENDING',
    "outcomeCode" TEXT,
    "senderCheck" "pm"."IntakeSenderCheck",
    "commentId" TEXT,
    "sourceDedupeHash" TEXT,
    "attachmentsDropped" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "InboundCommentEmail_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailCommentAddress_tokenHash_key" ON "pm"."EmailCommentAddress"("tokenHash");

CREATE INDEX "EmailCommentAddress_tenantId_workItemId_idx" ON "pm"."EmailCommentAddress"("tenantId", "workItemId");

CREATE INDEX "EmailCommentAddress_tenantId_expiresAt_idx" ON "pm"."EmailCommentAddress"("tenantId", "expiresAt");

CREATE UNIQUE INDEX "EmailCommentAddress_id_tenantId_key" ON "pm"."EmailCommentAddress"("id", "tenantId");

CREATE UNIQUE INDEX "EmailCommentAddress_tenantId_userId_workItemId_key" ON "pm"."EmailCommentAddress"("tenantId", "userId", "workItemId");

CREATE UNIQUE INDEX "InboundCommentEmail_svixId_key" ON "pm"."InboundCommentEmail"("svixId");

CREATE UNIQUE INDEX "InboundCommentEmail_emailId_key" ON "pm"."InboundCommentEmail"("emailId");

CREATE INDEX "InboundCommentEmail_tenantId_addressId_receivedAt_idx" ON "pm"."InboundCommentEmail"("tenantId", "addressId", "receivedAt");

CREATE INDEX "InboundCommentEmail_tenantId_receivedAt_idx" ON "pm"."InboundCommentEmail"("tenantId", "receivedAt");

CREATE INDEX "InboundCommentEmail_tenantId_workItemId_idx" ON "pm"."InboundCommentEmail"("tenantId", "workItemId");

CREATE UNIQUE INDEX "InboundCommentEmail_tenantId_sourceDedupeHash_key" ON "pm"."InboundCommentEmail"("tenantId", "sourceDedupeHash");

ALTER TABLE "pm"."EmailCommentAddress" ADD CONSTRAINT "EmailCommentAddress_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."EmailCommentAddress" ADD CONSTRAINT "EmailCommentAddress_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "public"."TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."EmailCommentAddress" ADD CONSTRAINT "EmailCommentAddress_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_addressId_tenantId_fkey" FOREIGN KEY ("addressId", "tenantId") REFERENCES "pm"."EmailCommentAddress"("id", "tenantId") ON DELETE SET NULL ("addressId") ON UPDATE NO ACTION;

ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) The sweep's index ─────────────────────────────────────────
-- A workspace's pending replies on their own; its read names the 'PENDING'
-- literal, which a bound parameter could not prove (Islestone's decision 758).
CREATE INDEX "InboundCommentEmail_pending" ON "pm"."InboundCommentEmail"("tenantId", "receivedAt") WHERE "status" = 'PENDING';

-- ─── 3) CHECKs ────────────────────────────────────────────────────

-- SHA-256 in lower-case hex: a token written in its place is refused.
ALTER TABLE "pm"."EmailCommentAddress" ADD CONSTRAINT "EmailCommentAddress_token_hash_shape"
    CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "pm"."EmailCommentAddress" ADD CONSTRAINT "EmailCommentAddress_expires_after_created"
    CHECK ("expiresAt" > "createdAt");

-- A dropped or failed reply names why, from a closed list; no other does.
ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_outcome_with_status"
    CHECK (("status" IN ('DROPPED', 'FAILED')) = ("outcomeCode" IS NOT NULL));
ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_outcome_codes"
    CHECK ("outcomeCode" IS NULL OR "outcomeCode" IN (
        'CLOSED', 'THROTTLED', 'THROTTLED_WORKSPACE', 'ADDRESS_GONE', 'NO_CONTENT', 'AUTO_REPLY',
        'SENDER_MISMATCH', 'SENDER_UNVERIFIED', 'MEMBER_NOT_ACTIVE', 'NOT_ALLOWED', 'ITEM_UNAVAILABLE',
        'DUPLICATE', 'STORE_FAILED', 'FETCH_FAILED', 'FETCH_NO_API_KEY', 'FETCH_NOT_FOUND', 'FETCH_UNAUTHORISED', 'FETCH_MALFORMED'));
-- A posted reply names its comment and its message; nothing else does.
ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_comment_when_processed"
    CHECK (CASE WHEN "status" = 'PROCESSED'
                THEN "commentId" IS NOT NULL AND "sourceDedupeHash" IS NOT NULL
                ELSE "commentId" IS NULL AND "sourceDedupeHash" IS NULL END);
ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_settled_at"
    CHECK (("status" = 'PENDING') = ("settledAt" IS NULL));
ALTER TABLE "pm"."InboundCommentEmail" ADD CONSTRAINT "InboundCommentEmail_counts_nonnegative"
    CHECK ("attachmentsDropped" >= 0 AND "attempts" >= 0);

-- ─── 4) Notification preferences ──────────────────────────────────
-- A comment on a watched item may be mailed at once; a reply that was not posted
-- never is. The lists equal `PREFERENCE_RULES`
-- (`src/lib/modules/pm/notification-preferences.ts`).
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_immediate_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_immediate_types"
    CHECK ("emailDelivery" <> 'IMMEDIATE' OR "type" IN ('PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE', 'PM_WORK_ITEM_COMMENTED'));

ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT', 'PM_WEBHOOK_HELD', 'PM_IMPORT_COMPLETED', 'PM_IMPORT_FAILED', 'PM_EMAIL_COMMENT_NOT_POSTED') OR "emailDelivery" = 'OFF');

-- ─── 5) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."EmailCommentAddress" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."InboundCommentEmail" TO app_user;
    END IF;
END
$$;

-- ─── 6) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['EmailCommentAddress', 'InboundCommentEmail']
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
