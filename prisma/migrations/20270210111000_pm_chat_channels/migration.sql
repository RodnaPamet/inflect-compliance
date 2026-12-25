-- Islestone module A38e: the Slack channels automation rules post to (Islestone's
-- migration 20270129120100_chat_channels, its sub-phase 5.4b, same licensor; its
-- owner decisions 710 to 712), in the `pm` schema. Nothing posted is stored.
--
-- Everything here adds, and the replaced CHECK admits every row the last one did:
-- the new type did not exist before the migration above.

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."ChatChannelStatus" AS ENUM ('ENABLED', 'REMOVED');
-- CreateEnum
CREATE TYPE "pm"."ChatChannelRemovalReason" AS ENUM ('NOT_IN_CHANNEL', 'CHANNEL_NOT_FOUND', 'ARCHIVED');

-- CreateTable
CREATE TABLE "pm"."ChatChannel" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "providerChannelId" TEXT NOT NULL,
    "channelNameEncrypted" TEXT NOT NULL,
    "sharedOutside" BOOLEAN NOT NULL DEFAULT false,
    "status" "pm"."ChatChannelStatus" NOT NULL DEFAULT 'ENABLED',
    "removalReason" "pm"."ChatChannelRemovalReason",
    "addedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatChannel_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ChatChannel_tenantId_createdAt_idx" ON "pm"."ChatChannel"("tenantId", "createdAt");
CREATE UNIQUE INDEX "ChatChannel_connectionId_providerChannelId_key" ON "pm"."ChatChannel"("connectionId", "providerChannelId");

ALTER TABLE "pm"."ChatChannel" ADD CONSTRAINT "ChatChannel_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A channel goes with its connection.
ALTER TABLE "pm"."ChatChannel" ADD CONSTRAINT "ChatChannel_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "pm"."ChatConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECKs (the catalogue test: tests/integration/pm-chat-channels.test.ts) ─
-- Slack's public (`C…`) and private (`G…`) channels; never a direct message (`D…`).
ALTER TABLE "pm"."ChatChannel" ADD CONSTRAINT "ChatChannel_provider_channel_shape" CHECK ("providerChannelId" ~ '^[CG][A-Z0-9]{2,30}$');
-- The name is only ever stored encrypted (the manifest's envelope).
ALTER TABLE "pm"."ChatChannel" ADD CONSTRAINT "ChatChannel_ciphertext_shape" CHECK ("channelNameEncrypted" ~ '^v[12]:');
-- A removal names its reason; nothing else does.
ALTER TABLE "pm"."ChatChannel" ADD CONSTRAINT "ChatChannel_removal_reason_with_status"
    CHECK (("status" = 'REMOVED') = ("removalReason" IS NOT NULL));

-- The list equals the `inAppOnly` types of `src/lib/modules/pm/notification-preferences.ts`.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT', 'PM_WEBHOOK_HELD', 'PM_IMPORT_COMPLETED', 'PM_IMPORT_FAILED', 'PM_EMAIL_COMMENT_NOT_POSTED', 'PM_CHAT_CONNECTION_STOPPED', 'PM_CHAT_CHANNEL_REMOVED') OR "emailDelivery" = 'OFF');

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ChatChannel" TO app_user;
        REVOKE TRUNCATE ON "pm"."ChatChannel" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
ALTER TABLE "pm"."ChatChannel" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pm"."ChatChannel" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "pm"."ChatChannel";
CREATE POLICY tenant_isolation ON "pm"."ChatChannel" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "pm"."ChatChannel";
CREATE POLICY tenant_isolation_insert ON "pm"."ChatChannel" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "pm"."ChatChannel";
CREATE POLICY superuser_bypass ON "pm"."ChatChannel" USING (current_setting('role') != 'app_user');
DROP POLICY IF EXISTS module_visibility ON "pm"."ChatChannel";
CREATE POLICY module_visibility ON "pm"."ChatChannel" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'PM' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
