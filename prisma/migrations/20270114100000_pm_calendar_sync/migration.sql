-- Islestone module A18a: calendar sync (module map; Islestone's migrations
-- 20261218130000_calendar_sync_enums and 20261218130100_calendar_sync, its
-- sub-phase 3.3b, same licensor; its ADR 0011 and owner decisions 225 to 240),
-- in the `pm` schema.
--
-- 1) Prisma's DDL: the four enums, TenantCalendarSettings (the workspace's
--    switch, no row being off), CalendarConnection (a member's own calendar)
--    and CalendarSyncedEvent (one per event the module put in it).
-- 2) What Prisma cannot declare: one synced event per connection and work item
--    or milestone (partial uniques), the kind naming exactly one of them, the
--    closed lists of codes, the identifiers' shapes and lengths, a token
--    present exactly while it can be used and only ever stored as the
--    encryption extension's envelope.
-- 3) Grants. The settings row is never deleted by app_user; the teardown
--    deletes connections and their events.
-- 4) Row-level security with the module-visibility policy.
--
-- Islestone's columns for Microsoft 365's consent are left out: that consent is
-- the Platform's `TenantCalendarConsent`. The previous release reads none of
-- these tables. Each construct has a catalogue test
-- (tests/integration/pm-calendar-sync.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateEnum
CREATE TYPE "pm"."CalendarProvider" AS ENUM ('GOOGLE', 'MICROSOFT');

-- CreateEnum
CREATE TYPE "pm"."CalendarConnectionState" AS ENUM ('CONNECTED', 'REVOKED', 'DISCONNECTING', 'CALENDAR_REMOVED');

-- CreateEnum
CREATE TYPE "pm"."CalendarSyncedEventKind" AS ENUM ('WORK_ITEM', 'MILESTONE');

-- CreateEnum
CREATE TYPE "pm"."CalendarSyncedEventState" AS ENUM ('PUSHED', 'PENDING_DELETE', 'FAILED', 'REMOVED_IN_CALENDAR');

-- CreateTable
CREATE TABLE "pm"."TenantCalendarSettings" (
    "tenantId" TEXT NOT NULL,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantCalendarSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "pm"."CalendarConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" "pm"."CalendarProvider" NOT NULL,
    "state" "pm"."CalendarConnectionState" NOT NULL DEFAULT 'CONNECTED',
    "tokenEncrypted" TEXT,
    "scopesGranted" TEXT[],
    "externalCalendarId" TEXT,
    "syncCursor" TEXT,
    "revokedReason" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."CalendarSyncedEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "kind" "pm"."CalendarSyncedEventKind" NOT NULL,
    "workItemId" TEXT,
    "milestoneId" TEXT,
    "remoteEventId" TEXT NOT NULL DEFAULT '',
    "clientEventId" TEXT NOT NULL,
    "pushedDueDate" DATE NOT NULL,
    "contentHash" TEXT NOT NULL,
    "remoteVersion" TEXT,
    "state" "pm"."CalendarSyncedEventState" NOT NULL DEFAULT 'PUSHED',
    "lastError" TEXT,
    "lastPushedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarSyncedEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CalendarConnection_tenantId_state_idx" ON "pm"."CalendarConnection"("tenantId", "state");

-- CreateIndex
CREATE INDEX "CalendarConnection_userId_idx" ON "pm"."CalendarConnection"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CalendarConnection_tenantId_userId_provider_key" ON "pm"."CalendarConnection"("tenantId", "userId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "CalendarConnection_id_tenantId_key" ON "pm"."CalendarConnection"("id", "tenantId");

-- CreateIndex
CREATE INDEX "CalendarSyncedEvent_tenantId_connectionId_state_idx" ON "pm"."CalendarSyncedEvent"("tenantId", "connectionId", "state");

-- CreateIndex
CREATE INDEX "CalendarSyncedEvent_tenantId_workItemId_idx" ON "pm"."CalendarSyncedEvent"("tenantId", "workItemId");

-- CreateIndex
CREATE INDEX "CalendarSyncedEvent_tenantId_milestoneId_idx" ON "pm"."CalendarSyncedEvent"("tenantId", "milestoneId");

-- AddForeignKey
ALTER TABLE "pm"."TenantCalendarSettings" ADD CONSTRAINT "TenantCalendarSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "pm"."CalendarConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;



-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- One synced event per connection and item, and per connection and milestone.
CREATE UNIQUE INDEX "CalendarSyncedEvent_one_per_item" ON "pm"."CalendarSyncedEvent"("connectionId", "workItemId") WHERE "workItemId" IS NOT NULL;
CREATE UNIQUE INDEX "CalendarSyncedEvent_one_per_milestone" ON "pm"."CalendarSyncedEvent"("connectionId", "milestoneId") WHERE "milestoneId" IS NOT NULL;

-- The kind names exactly one source.
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_kind_source" CHECK (
    ("kind" = 'WORK_ITEM' AND "workItemId" IS NOT NULL AND "milestoneId" IS NULL)
    OR ("kind" = 'MILESTONE' AND "milestoneId" IS NOT NULL AND "workItemId" IS NULL)
);
-- The module's own identifiers: 40 and 32 lowercase hex characters.
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_client_event_id_shape"
    CHECK ("clientEventId" ~ '^[0-9a-f]{40}$');
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_content_hash_shape"
    CHECK ("contentHash" ~ '^[0-9a-f]{32}$');
-- The provider's identifiers are opaque and bounded.
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_remote_event_id_length"
    CHECK (char_length("remoteEventId") <= 1024);
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_remote_version_length"
    CHECK ("remoteVersion" IS NULL OR char_length("remoteVersion") <= 512);
-- A failure is a code from a closed list, never a provider body.
ALTER TABLE "pm"."CalendarSyncedEvent" ADD CONSTRAINT "CalendarSyncedEvent_last_error_code"
    CHECK ("lastError" IS NULL OR "lastError" IN ('UNCONFIRMED', 'PROVIDER_ERROR', 'NOT_FOUND', 'REFUSED'));

-- A connection's token is present exactly while it can be used: always while
-- CONNECTED, never once REVOKED; the teardown (DISCONNECTING) may still hold
-- it to delete the member's events, and destroys it after.
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_token_present"
    CHECK ("state" <> 'CONNECTED' OR "tokenEncrypted" IS NOT NULL);
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_token_destroyed"
    CHECK ("state" <> 'REVOKED' OR "tokenEncrypted" IS NULL);
-- Only ever stored encrypted (decision 238), so no path writes a token in plaintext.
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_token_ciphertext"
    CHECK ("tokenEncrypted" IS NULL OR "tokenEncrypted" ~ '^v[12]:');
-- A revocation carries its fixed reason, and only a revocation does.
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_revoked_reason"
    CHECK (("state" = 'REVOKED') = ("revokedReason" IS NOT NULL)
           AND ("revokedReason" IS NULL OR "revokedReason" IN ('ACCESS_WITHDRAWN', 'GRANT_INVALID')));
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_external_calendar_id_length"
    CHECK ("externalCalendarId" IS NULL OR char_length("externalCalendarId") BETWEEN 1 AND 1024);
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_sync_cursor_length"
    CHECK ("syncCursor" IS NULL OR char_length("syncCursor") BETWEEN 1 AND 2048);
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_scopes_bounded"
    CHECK (cardinality("scopesGranted") <= 20);

ALTER TABLE "pm"."TenantCalendarSettings" ADD CONSTRAINT "TenantCalendarSettings_version_positive" CHECK ("version" >= 1);

-- ─── 3) Grants ────────────────────────────────────────────────────
-- The REVOKE is explicit: the schema's default privileges may grant DELETE.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."TenantCalendarSettings" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."TenantCalendarSettings" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."CalendarConnection" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."CalendarSyncedEvent" TO app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['TenantCalendarSettings', 'CalendarConnection', 'CalendarSyncedEvent']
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
