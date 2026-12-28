-- One calendar connection per person, workspace and provider for the whole
-- product (owner decisions 825 and 856): the Platform's UserCalendarConnection
-- holds the token and the calendar "Inflect"; the PM module's
-- CalendarConnection becomes the feed of a member's work items on it.
--
-- Everything here adds. The previous release goes on running beside it: it
-- names none of the new columns, their defaults hold for the rows it writes,
-- and it writes nothing into "pm"."CalendarConnection", because
-- PM_CALENDAR_SYNC is closed in every deployment. One thing it cannot do: a
-- Google connection made by this release has no access to the person's first
-- calendar, where the previous one writes; it would end such a connection as
-- withdrawn, and the person would connect again. The module's own
-- "tokenEncrypted" and "scopesGranted" stay for that release and go with the
-- next one.

-- ─── 1) The connection ────────────────────────────────────────────
ALTER TABLE "UserCalendarConnection"
    ADD COLUMN "externalCalendarId" TEXT,
    ADD COLUMN "calendarRemovedAt" TIMESTAMP(3),
    ADD COLUMN "deadlinesEnabled" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "moduleFeeds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE UNIQUE INDEX "UserCalendarConnection_id_tenantId_key" ON "UserCalendarConnection"("id", "tenantId");

-- The provider's identifier is opaque and bounded; a deleted calendar has none.
ALTER TABLE "UserCalendarConnection" ADD CONSTRAINT "UserCalendarConnection_external_calendar_id_length"
    CHECK ("externalCalendarId" IS NULL OR char_length("externalCalendarId") BETWEEN 1 AND 1024);
ALTER TABLE "UserCalendarConnection" ADD CONSTRAINT "UserCalendarConnection_removed_has_no_calendar"
    CHECK ("calendarRemovedAt" IS NULL OR "externalCalendarId" IS NULL);
ALTER TABLE "UserCalendarConnection" ADD CONSTRAINT "UserCalendarConnection_module_feeds_bounded"
    CHECK (cardinality("moduleFeeds") <= 10);

-- Which calendar an event was written to. NULL is the person's first calendar,
-- where the previous release writes: what it writes beside this one is read as
-- such, and moved.
ALTER TABLE "UserCalendarEventMapping" ADD COLUMN "externalCalendarId" TEXT;
ALTER TABLE "UserCalendarEventMapping" ADD CONSTRAINT "UserCalendarEventMapping_external_calendar_id_length"
    CHECK ("externalCalendarId" IS NULL OR char_length("externalCalendarId") BETWEEN 1 AND 1024);

-- ─── 2) The module's feed ─────────────────────────────────────────
ALTER TABLE "pm"."CalendarConnection" ADD COLUMN "credentialId" TEXT;

CREATE INDEX "CalendarConnection_credentialId_tenantId_idx" ON "pm"."CalendarConnection"("credentialId", "tenantId");

ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_credentialId_tenantId_fkey"
    FOREIGN KEY ("credentialId", "tenantId") REFERENCES "UserCalendarConnection"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A feed that is on names the connection it uses, where it carried its token before.
ALTER TABLE "pm"."CalendarConnection" DROP CONSTRAINT "CalendarConnection_token_present";
ALTER TABLE "pm"."CalendarConnection" ADD CONSTRAINT "CalendarConnection_on_names_its_connection"
    CHECK ("state" <> 'CONNECTED' OR "credentialId" IS NOT NULL);
