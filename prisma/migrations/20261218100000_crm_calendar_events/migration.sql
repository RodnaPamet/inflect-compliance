-- Inflect Business P08.3a: a team calendar's busy times read into CRM.
--
-- A calendar connection (P08.1) is read with free and busy access only. Each
-- event is kept once per connection and provider id with the provider's
-- revision of it, and changes only at a higher revision, so three copies of
-- one change are one row and a delayed older copy never brings back what a
-- later one took away. An event keeps no title, description or people.
--
-- The synthetic provider's calendar is a table of its own, written once, so a
-- calendar sync can be rehearsed with no provider.

-- CreateEnum
CREATE TYPE "CrmCalendarEventStatus" AS ENUM ('BUSY', 'FREE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CrmCalendarRecurrenceFrequency" AS ENUM ('DAILY', 'WEEKLY');

-- AlterTable
ALTER TABLE "CrmChannelConnection" ADD COLUMN "syncFullReadSince" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CrmCalendarEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerVersion" INTEGER NOT NULL,
    "status" "CrmCalendarEventStatus" NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "timeZone" TEXT,
    "recurrenceFrequency" "CrmCalendarRecurrenceFrequency",
    "recurrenceInterval" INTEGER,
    "recurrenceCount" INTEGER,
    "recurrenceUntil" TIMESTAMP(3),
    "seriesEventId" TEXT,
    "originalStartsAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmCalendarEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmChannelFixtureEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerVersion" INTEGER NOT NULL,
    "status" "CrmCalendarEventStatus" NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "timeZone" TEXT,
    "recurrenceFrequency" "CrmCalendarRecurrenceFrequency",
    "recurrenceInterval" INTEGER,
    "recurrenceCount" INTEGER,
    "recurrenceUntil" TIMESTAMP(3),
    "seriesEventId" TEXT,
    "originalStartsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmChannelFixtureEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmCalendarEvent_tenantId_connectionId_startsAt_idx" ON "CrmCalendarEvent"("tenantId", "connectionId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCalendarEvent_tenantId_id_key" ON "CrmCalendarEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCalendarEvent_tenantId_connectionId_providerEventId_key" ON "CrmCalendarEvent"("tenantId", "connectionId", "providerEventId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmChannelFixtureEvent_tenantId_id_key" ON "CrmChannelFixtureEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmChannelFixtureEvent_tenantId_connectionId_seq_key" ON "CrmChannelFixtureEvent"("tenantId", "connectionId", "seq");

-- AddForeignKey
ALTER TABLE "CrmCalendarEvent" ADD CONSTRAINT "CrmCalendarEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCalendarEvent" ADD CONSTRAINT "CrmCalendarEvent_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmChannelFixtureEvent" ADD CONSTRAINT "CrmChannelFixtureEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmChannelFixtureEvent" ADD CONSTRAINT "CrmChannelFixtureEvent_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shape ──────────────────────────────────────────────────────────────────
-- An event ends after it starts and lasts at most a year and a day. A series
-- names its zone, frequency and interval together; an exception names its
-- series and the occurrence it replaces together; nothing is both. Only a
-- cancelled event is stamped removed.
ALTER TABLE "CrmCalendarEvent" ADD CONSTRAINT "CrmCalendarEvent_shape"
    CHECK (
        "providerEventId" ~ '^[^[:cntrl:]]{1,200}$'
        AND "providerVersion" >= 1
        AND "endsAt" > "startsAt"
        AND "endsAt" <= "startsAt" + interval '367 days'
        AND (("recurrenceFrequency" IS NULL) = ("recurrenceInterval" IS NULL))
        AND (("recurrenceFrequency" IS NULL) = ("timeZone" IS NULL))
        AND ("recurrenceFrequency" IS NOT NULL OR ("recurrenceCount" IS NULL AND "recurrenceUntil" IS NULL))
        AND ("recurrenceInterval" IS NULL OR "recurrenceInterval" BETWEEN 1 AND 366)
        AND ("recurrenceCount" IS NULL OR "recurrenceCount" BETWEEN 1 AND 5000)
        AND ("recurrenceUntil" IS NULL OR "recurrenceUntil" >= "startsAt")
        AND (("seriesEventId" IS NULL) = ("originalStartsAt" IS NULL))
        AND ("seriesEventId" IS NULL OR ("seriesEventId" ~ '^[^[:cntrl:]]{1,200}$' AND "seriesEventId" <> "providerEventId"))
        AND ("seriesEventId" IS NULL OR "recurrenceFrequency" IS NULL)
        AND ("removedAt" IS NULL OR "status" = 'CANCELLED')
    );

ALTER TABLE "CrmChannelFixtureEvent" ADD CONSTRAINT "CrmChannelFixtureEvent_shape"
    CHECK (
        "seq" >= 1
        AND "providerEventId" ~ '^[^[:cntrl:]]{1,200}$'
        AND ("seriesEventId" IS NULL OR "seriesEventId" ~ '^[^[:cntrl:]]{1,200}$')
    );

-- ─── A connection's full read is a sync result ─────────────────────────────
-- As 20261217140000, with `syncFullReadSince` among the synchronisation's own
-- columns: a new connection has none, and setting or clearing it moves no
-- version.
CREATE OR REPLACE FUNCTION crm_channel_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."contentEnabledAt" IS NOT NULL OR NEW."replyEnabledAt" IS NOT NULL
           OR NEW."writeEnabledAt" IS NOT NULL OR NEW."syncPausedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL
           OR NEW."lastSyncAt" IS NOT NULL OR NEW."syncCursor" IS NOT NULL OR NEW."syncFailureCount" <> 0
           OR NEW."syncFullReadSince" IS NOT NULL OR NEW."lastCheckedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FRESH: a connection starts at version 1 with the least access, never synced or checked';
        END IF;
        RETURN NEW;
    END IF;
    -- The key-rotation sweeps re-wrap the encrypted columns with a raw UPDATE:
    -- ciphertext in, `v2:` ciphertext out, every other column unchanged.
    IF (to_jsonb(NEW) - 'channelAddress' - 'grantToken' - 'updatedAt')
           = (to_jsonb(OLD) - 'channelAddress' - 'grantToken' - 'updatedAt')
       AND (NEW."channelAddress" IS NOT DISTINCT FROM OLD."channelAddress"
            OR (OLD."channelAddress" ~ '^v[12]:' AND NEW."channelAddress" ~ '^v2:'))
       AND (NEW."grantToken" IS NOT DISTINCT FROM OLD."grantToken"
            OR (OLD."grantToken" ~ '^v[12]:' AND NEW."grantToken" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    IF OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_REVOKED: a revoked connection is never changed';
    END IF;
    IF NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."provider" IS DISTINCT FROM OLD."provider"
       OR NEW."channelAddressHash" IS DISTINCT FROM OLD."channelAddressHash"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FROZEN: a connection''s kind, provider, address and creation are never changed';
    END IF;
    -- A manager's change (anything but the sync and check results) moves the
    -- version by one; a sync or check result alone leaves it where it was, so
    -- a background synchronisation never makes a manager's page stale.
    IF (to_jsonb(NEW) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'syncFullReadSince'
            - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'syncFullReadSince'
            - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode') THEN
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a manager''s change to a connection moves its version by one';
        END IF;
    ELSIF NEW."version" <> OLD."version" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a sync or check result moves no version';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── An event changes only forward ──────────────────────────────────────────
-- It is written live (never as removed) on a calendar connection. Its
-- workspace, connection, provider id and creation never change. Afterwards it
-- changes in three ways only: a HIGHER provider revision replaces its state
-- (and brings it back if it was removed); a synchronisation that saw it again
-- stamps `lastSeenAt` alone; a finished full read that no longer found it
-- cancels it and stamps `removedAt`, once.
CREATE OR REPLACE FUNCTION crm_calendar_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    connection_kind text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "kind"::text INTO connection_kind FROM "CrmChannelConnection"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId";
        IF connection_kind IS DISTINCT FROM 'CALENDAR' THEN
            RAISE EXCEPTION 'CRM_CALENDAR_EVENT_CONNECTION: an event belongs to a calendar connection';
        END IF;
        IF NEW."removedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CALENDAR_EVENT_FRESH: an event is written live, never as removed';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."connectionId" IS DISTINCT FROM OLD."connectionId"
       OR NEW."providerEventId" IS DISTINCT FROM OLD."providerEventId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_CALENDAR_EVENT_FROZEN: an event''s connection, provider id and creation are never changed';
    END IF;
    IF NEW."providerVersion" > OLD."providerVersion" THEN
        IF NEW."removedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CALENDAR_EVENT_FRESH: a newer revision is live, never removed';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."providerVersion" < OLD."providerVersion" THEN
        RAISE EXCEPTION 'CRM_CALENDAR_EVENT_REVISION: an older revision never replaces a newer one';
    END IF;
    IF (to_jsonb(NEW) - 'lastSeenAt' - 'updatedAt') = (to_jsonb(OLD) - 'lastSeenAt' - 'updatedAt') THEN
        RETURN NEW;
    END IF;
    IF OLD."removedAt" IS NULL AND NEW."removedAt" IS NOT NULL AND NEW."status" = 'CANCELLED'
       AND (to_jsonb(NEW) - 'status' - 'removedAt' - 'updatedAt') = (to_jsonb(OLD) - 'status' - 'removedAt' - 'updatedAt') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CRM_CALENDAR_EVENT_REVISION: an event changes only at a higher provider revision';
END;
$$;
DROP TRIGGER IF EXISTS crm_calendar_event_guard ON "CrmCalendarEvent";
CREATE TRIGGER crm_calendar_event_guard
    BEFORE INSERT OR UPDATE ON "CrmCalendarEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_calendar_event_guard();

-- The application deletes an event only with its connection's grant: once the
-- connection is revoked, its cached busy times go. A tenant purge, run by the
-- owning role, removes them with the tenant.
CREATE OR REPLACE FUNCTION crm_calendar_event_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('role') = 'app_user' AND NOT EXISTS (
        SELECT 1 FROM "CrmChannelConnection"
        WHERE "tenantId" = OLD."tenantId" AND "id" = OLD."connectionId" AND "revokedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'CRM_CALENDAR_EVENT_KEPT: an event is removed only when its connection is revoked';
    END IF;
    RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS crm_calendar_event_delete_guard ON "CrmCalendarEvent";
CREATE TRIGGER crm_calendar_event_delete_guard
    BEFORE DELETE ON "CrmCalendarEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_calendar_event_delete_guard();

-- ─── The synthetic calendar is written once ─────────────────────────────────
CREATE OR REPLACE FUNCTION crm_channel_fixture_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_CHANNEL_FIXTURE_WRITTEN_ONCE: a synthetic calendar change is never changed';
END;
$$;
DROP TRIGGER IF EXISTS crm_channel_fixture_event_guard ON "CrmChannelFixtureEvent";
CREATE TRIGGER crm_channel_fixture_event_guard
    BEFORE UPDATE ON "CrmChannelFixtureEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_channel_fixture_event_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "CrmCalendarEvent" TO app_user;
        GRANT SELECT, INSERT ON "CrmChannelFixtureEvent" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmChannelFixtureEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmCalendarEvent', 'CrmChannelFixtureEvent'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
