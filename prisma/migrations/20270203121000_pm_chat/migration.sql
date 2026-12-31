-- Slack in the PM module (Islestone module A38b; Islestone's
-- `20270127120100_chat`, sub-phase 5.4a, same licensor). Two tables in `pm`,
-- their CHECKs, grants and row-level security, and the preference CHECK widened
-- for `PM_CHAT_CONNECTION_STOPPED` (added alone in the migration before).

-- ─── 1) The enums and the tables ──────────────────────────────────
CREATE TYPE "pm"."ChatProvider" AS ENUM ('SLACK');
CREATE TYPE "pm"."ChatConnectionState" AS ENUM ('CONNECTED', 'REMOVED_AT_PROVIDER', 'DISCONNECTING');
CREATE TYPE "pm"."ChatConnectionStopReason" AS ENUM ('UNINSTALLED_AT_PROVIDER', 'TOKEN_REFUSED');

CREATE TABLE "pm"."ChatConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" "pm"."ChatProvider" NOT NULL,
    "providerWorkspaceId" TEXT NOT NULL,
    "nameEncrypted" TEXT NOT NULL,
    "tokenEncrypted" TEXT,
    "grantedScopes" TEXT[],
    "state" "pm"."ChatConnectionState" NOT NULL DEFAULT 'CONNECTED',
    "stopReason" "pm"."ChatConnectionStopReason",
    "connectedByUserId" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReceivedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."ChatIdentity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerUserId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActedAt" TIMESTAMP(3),

    CONSTRAINT "ChatIdentity_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ChatConnection_tenantId_state_idx" ON "pm"."ChatConnection"("tenantId", "state");
-- One Slack team, one workspace: the receiver finds a connection by it before any workspace is known.
CREATE UNIQUE INDEX "ChatConnection_provider_providerWorkspaceId_key" ON "pm"."ChatConnection"("provider", "providerWorkspaceId");
CREATE UNIQUE INDEX "ChatConnection_id_tenantId_key" ON "pm"."ChatConnection"("id", "tenantId");
CREATE INDEX "ChatIdentity_tenantId_userId_idx" ON "pm"."ChatIdentity"("tenantId", "userId");
CREATE INDEX "ChatIdentity_tenantId_connectionId_linkedAt_idx" ON "pm"."ChatIdentity"("tenantId", "connectionId", "linkedAt");
CREATE UNIQUE INDEX "ChatIdentity_connectionId_providerUserId_key" ON "pm"."ChatIdentity"("connectionId", "providerUserId");
CREATE UNIQUE INDEX "ChatIdentity_connectionId_userId_key" ON "pm"."ChatIdentity"("connectionId", "userId");

ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."ChatIdentity" ADD CONSTRAINT "ChatIdentity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A link goes with its connection and with its membership (Islestone's decision 705).
ALTER TABLE "pm"."ChatIdentity" ADD CONSTRAINT "ChatIdentity_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "pm"."ChatConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."ChatIdentity" ADD CONSTRAINT "ChatIdentity_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "public"."TenantMembership"("tenantId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) CHECKs (the catalogue test: tests/integration/pm-chat.test.ts) ─
ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_provider_workspace_shape" CHECK ("providerWorkspaceId" ~ '^T[A-Z0-9]{2,30}$');
ALTER TABLE "pm"."ChatIdentity" ADD CONSTRAINT "ChatIdentity_provider_user_shape" CHECK ("providerUserId" ~ '^[UW][A-Z0-9]{2,30}$');
-- The token and the name are only ever stored encrypted (the manifest's envelope).
ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_ciphertext_shape"
    CHECK ("nameEncrypted" ~ '^v[12]:' AND ("tokenEncrypted" IS NULL OR "tokenEncrypted" ~ '^v[12]:'));
-- A connected one holds its token, one Slack stopped holds none. One being
-- disconnected keeps it until the teardown has called `apps.uninstall`.
ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_token_while_connected"
    CHECK (("state" = 'CONNECTED' AND "tokenEncrypted" IS NOT NULL)
        OR ("state" = 'REMOVED_AT_PROVIDER' AND "tokenEncrypted" IS NULL)
        OR "state" = 'DISCONNECTING');
ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_stop_reason_with_state"
    CHECK (("state" = 'REMOVED_AT_PROVIDER') = ("stopReason" IS NOT NULL));
ALTER TABLE "pm"."ChatConnection" ADD CONSTRAINT "ChatConnection_scopes_bounded" CHECK (cardinality("grantedScopes") <= 50);

-- The list equals the `inAppOnly` types of `src/lib/modules/pm/notification-preferences.ts`.
ALTER TABLE "pm"."PmNotificationPreference" DROP CONSTRAINT "PmNotificationPreference_in_app_only_types";
ALTER TABLE "pm"."PmNotificationPreference" ADD CONSTRAINT "PmNotificationPreference_in_app_only_types"
    CHECK ("type" NOT IN ('PM_TIME_OFF_CHANGED_BY_OTHER', 'PM_CALENDAR_CHANGE_NOT_APPLIED', 'PM_FILE_QUARANTINED', 'PM_FILE_UNCHECKED', 'PM_AUTOMATION_RULE_HELD', 'PM_AUTOMATION_LIMIT_REACHED', 'PM_AUTOMATION_AUTHOR_LEFT', 'PM_WEBHOOK_HELD', 'PM_IMPORT_COMPLETED', 'PM_IMPORT_FAILED', 'PM_EMAIL_COMMENT_NOT_POSTED', 'PM_CHAT_CONNECTION_STOPPED') OR "emailDelivery" = 'OFF');

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ChatConnection", "pm"."ChatIdentity" TO app_user;
        REVOKE TRUNCATE ON "pm"."ChatConnection", "pm"."ChatIdentity" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ChatConnection', 'ChatIdentity']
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
