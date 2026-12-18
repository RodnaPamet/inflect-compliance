-- Inflect Business P08.3b: booking a time with a host.
--
-- A sales manager sets when a host can be booked (a schedule: zone, weekly
-- hours, meeting length, buffers, notice, horizon and how long a held time
-- waits). A seller HOLDS an offered time for a CRM person; the customer
-- confirms it, and later reschedules or cancels it, through single-use links
-- whose tokens are kept only as their SHA-256.
--
-- A host's held and booked times never overlap, buffers included: the
-- exclusion constraint below refuses the second of two, whatever wrote them,
-- so two requests for one time yield one booking. A hold expires on the
-- database's clock, and a confirmation is refused at or after that instant,
-- so a hold that expires while its confirmation is in flight has exactly one
-- outcome.

-- btree_gist gives the exclusion constraint its equality on text columns. It
-- is a trusted extension (contrib, PostgreSQL 13+), as pg_trgm is.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "CrmBookingScheduleStatus" AS ENUM ('ACTIVE', 'PAUSED', 'RETIRED');

-- CreateEnum
CREATE TYPE "CrmBookingStatus" AS ENUM ('HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'RESCHEDULED', 'ATTENDED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "CrmBookingLinkPurpose" AS ENUM ('CONFIRM', 'RESCHEDULE', 'CANCEL');

-- CreateTable
CREATE TABLE "CrmBookingSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduleLabel" TEXT NOT NULL,
    "hostUserId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "slotStepMinutes" INTEGER NOT NULL,
    "bufferBeforeMinutes" INTEGER NOT NULL DEFAULT 0,
    "bufferAfterMinutes" INTEGER NOT NULL DEFAULT 0,
    "minimumNoticeMinutes" INTEGER NOT NULL DEFAULT 0,
    "horizonDays" INTEGER NOT NULL,
    "holdMinutes" INTEGER NOT NULL,
    "weeklyHours" JSONB NOT NULL,
    "closedDates" JSONB NOT NULL DEFAULT '[]',
    "status" "CrmBookingScheduleStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmBookingSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmBooking" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "hostUserId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "blockedFrom" TIMESTAMP(3) NOT NULL,
    "blockedUntil" TIMESTAMP(3) NOT NULL,
    "timeZone" TEXT NOT NULL,
    "status" "CrmBookingStatus" NOT NULL DEFAULT 'HELD',
    "holdExpiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" TEXT,
    "cancelledByUserId" TEXT,
    "cancelReason" TEXT,
    "rescheduledAt" TIMESTAMP(3),
    "outcomeAt" TIMESTAMP(3),
    "outcomeByUserId" TEXT,
    "rescheduledFromId" TEXT,
    "commandId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmBookingLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "linkPurpose" "CrmBookingLinkPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdByUserId" TEXT,
    "commandId" TEXT,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmBookingLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmBookingSchedule_tenantId_status_createdAt_idx" ON "CrmBookingSchedule"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CrmBookingSchedule_tenantId_connectionId_idx" ON "CrmBookingSchedule"("tenantId", "connectionId");

-- CreateIndex
CREATE INDEX "CrmBookingSchedule_tenantId_hostUserId_idx" ON "CrmBookingSchedule"("tenantId", "hostUserId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBookingSchedule_tenantId_id_key" ON "CrmBookingSchedule"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmBooking_tenantId_scheduleId_startsAt_idx" ON "CrmBooking"("tenantId", "scheduleId", "startsAt");

-- CreateIndex
CREATE INDEX "CrmBooking_tenantId_hostUserId_startsAt_idx" ON "CrmBooking"("tenantId", "hostUserId", "startsAt");

-- CreateIndex
CREATE INDEX "CrmBooking_tenantId_personId_idx" ON "CrmBooking"("tenantId", "personId");

-- CreateIndex
CREATE INDEX "CrmBooking_tenantId_status_startsAt_idx" ON "CrmBooking"("tenantId", "status", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBooking_tenantId_id_key" ON "CrmBooking"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBooking_tenantId_commandId_key" ON "CrmBooking"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBooking_tenantId_rescheduledFromId_key" ON "CrmBooking"("tenantId", "rescheduledFromId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBookingLink_tokenHash_key" ON "CrmBookingLink"("tokenHash");

-- CreateIndex
CREATE INDEX "CrmBookingLink_tenantId_bookingId_linkPurpose_idx" ON "CrmBookingLink"("tenantId", "bookingId", "linkPurpose");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBookingLink_tenantId_id_key" ON "CrmBookingLink"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmBookingLink_tenantId_commandId_key" ON "CrmBookingLink"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmBookingSchedule" ADD CONSTRAINT "CrmBookingSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBookingSchedule" ADD CONSTRAINT "CrmBookingSchedule_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_tenantId_scheduleId_fkey" FOREIGN KEY ("tenantId", "scheduleId") REFERENCES "CrmBookingSchedule"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_tenantId_rescheduledFromId_fkey" FOREIGN KEY ("tenantId", "rescheduledFromId") REFERENCES "CrmBooking"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBookingLink" ADD CONSTRAINT "CrmBookingLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmBookingLink" ADD CONSTRAINT "CrmBookingLink_tenantId_bookingId_fkey" FOREIGN KEY ("tenantId", "bookingId") REFERENCES "CrmBooking"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shape ──────────────────────────────────────────────────────────────────
-- A schedule's figures stay in the ranges the usecase offers; its hours and
-- closed days are JSON lists (their entries are checked by the usecase).
ALTER TABLE "CrmBookingSchedule" ADD CONSTRAINT "CrmBookingSchedule_shape"
    CHECK (
        char_length("scheduleLabel") BETWEEN 1 AND 80
        AND char_length("timeZone") BETWEEN 1 AND 64
        AND "durationMinutes" BETWEEN 5 AND 480 AND "durationMinutes" % 5 = 0
        AND "slotStepMinutes" BETWEEN 5 AND 240 AND "slotStepMinutes" % 5 = 0
        AND "bufferBeforeMinutes" BETWEEN 0 AND 240
        AND "bufferAfterMinutes" BETWEEN 0 AND 240
        AND "minimumNoticeMinutes" BETWEEN 0 AND 43200
        AND "horizonDays" BETWEEN 1 AND 90
        AND "holdMinutes" BETWEEN 15 AND 10080
        AND jsonb_typeof("weeklyHours") = 'array'
        AND jsonb_array_length("weeklyHours") BETWEEN 1 AND 21
        AND jsonb_typeof("closedDates") = 'array'
        AND jsonb_array_length("closedDates") <= 366
        AND "version" >= 1
    );

-- A booking's meeting sits inside the time it blocks, lasts at most eight
-- hours, and its hold ends no later than the meeting starts. Who ended it,
-- why and when go together; so do an outcome and who recorded it.
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_shape"
    CHECK (
        "endsAt" > "startsAt"
        AND "endsAt" <= "startsAt" + interval '8 hours'
        AND "blockedFrom" <= "startsAt" AND "blockedUntil" >= "endsAt"
        AND "blockedFrom" >= "startsAt" - interval '4 hours'
        AND "blockedUntil" <= "endsAt" + interval '4 hours'
        AND "holdExpiresAt" <= "startsAt"
        AND char_length("timeZone") BETWEEN 1 AND 64
        AND "commandId" ~ '^[A-Za-z0-9:_-]{8,120}$'
        AND "version" >= 1
        AND (("cancelledAt" IS NULL) = ("cancelledBy" IS NULL))
        AND (("cancelledAt" IS NULL) = ("cancelReason" IS NULL))
        AND ("cancelledBy" IS NULL OR "cancelledBy" IN ('SELLER', 'CUSTOMER', 'SYSTEM'))
        AND ("cancelReason" IS NULL OR "cancelReason" IN ('CUSTOMER_REQUEST', 'SELLER_REQUEST', 'HOST_UNAVAILABLE', 'CALENDAR_CONFLICT', 'OTHER'))
        AND (("cancelledBy" = 'SELLER') = ("cancelledByUserId" IS NOT NULL))
        AND (("cancelledAt" IS NOT NULL) = ("status" = 'CANCELLED'))
        AND (("rescheduledAt" IS NOT NULL) = ("status" = 'RESCHEDULED'))
        AND (("outcomeAt" IS NOT NULL) = ("status" IN ('ATTENDED', 'NO_SHOW')))
        AND (("outcomeAt" IS NULL) = ("outcomeByUserId" IS NULL))
        AND ("confirmedAt" IS NOT NULL OR "status" IN ('HELD', 'EXPIRED', 'CANCELLED'))
        AND ("rescheduledFromId" IS NULL OR "rescheduledFromId" <> "id")
    );

-- A link's token is a SHA-256; it is used or revoked, never both. A person
-- who revokes one is named; CRM revoking the links a booking no longer needs
-- (when it is confirmed, moved or cancelled) names nobody.
ALTER TABLE "CrmBookingLink" ADD CONSTRAINT "CrmBookingLink_shape"
    CHECK (
        "tokenHash" ~ '^[0-9a-f]{64}$'
        AND NOT ("usedAt" IS NOT NULL AND "revokedAt" IS NOT NULL)
        AND ("revokedByUserId" IS NULL OR "revokedAt" IS NOT NULL)
        AND ("commandId" IS NULL OR "commandId" ~ '^[A-Za-z0-9:_-]{8,120}$')
        AND ("commandId" IS NULL OR "createdByUserId" IS NOT NULL)
    );

-- ─── One host, one booking at a time ───────────────────────────────────────
-- Every booking that still takes its time (held, confirmed, or a meeting
-- that happened) blocks its host from the start of its buffer before to the
-- end of its buffer after. A second overlapping one is refused, by any
-- writer. An expired hold still counts until it is stamped EXPIRED: the
-- usecase stamps a host's lapsed holds before it holds a new time.
ALTER TABLE "CrmBooking" ADD CONSTRAINT "CrmBooking_host_no_overlap"
    EXCLUDE USING gist (
        "tenantId" WITH =,
        "hostUserId" WITH =,
        tsrange("blockedFrom", "blockedUntil", '[)') WITH &&
    ) WHERE ("status" IN ('HELD', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'));

-- ─── A schedule changes one version at a time; RETIRED is final ───────────
CREATE OR REPLACE FUNCTION crm_booking_schedule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    connection_kind text;
BEGIN
    IF TG_OP = 'INSERT' OR NEW."connectionId" IS DISTINCT FROM OLD."connectionId" THEN
        SELECT "kind"::text INTO connection_kind FROM "CrmChannelConnection"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId";
        IF connection_kind IS DISTINCT FROM 'CALENDAR' THEN
            RAISE EXCEPTION 'CRM_BOOKING_SCHEDULE_CALENDAR: a schedule reads a calendar connection';
        END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'ACTIVE' THEN
            RAISE EXCEPTION 'CRM_BOOKING_SCHEDULE_FRESH: a schedule starts ACTIVE at version 1';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_BOOKING_SCHEDULE_FROZEN: a schedule''s workspace and creation are never changed';
    END IF;
    IF OLD."status" = 'RETIRED' THEN
        RAISE EXCEPTION 'CRM_BOOKING_SCHEDULE_RETIRED: a retired schedule is final';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_BOOKING_SCHEDULE_VERSION: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_booking_schedule_guard ON "CrmBookingSchedule";
CREATE TRIGGER crm_booking_schedule_guard
    BEFORE INSERT OR UPDATE ON "CrmBookingSchedule"
    FOR EACH ROW EXECUTE FUNCTION crm_booking_schedule_guard();

-- ─── A booking moves only along its graph ──────────────────────────────────
-- Written HELD (a seller's hold, not yet expired) or CONFIRMED (a customer's
-- reschedule, naming the booking it replaces, which must have just become
-- RESCHEDULED). Afterwards the time, host, person, hold and command never
-- change, the version moves by one, and the status only:
--   HELD      -> CONFIRMED  while the hold stands (database clock)
--   HELD      -> EXPIRED    once it has lapsed
--   HELD      -> CANCELLED
--   CONFIRMED -> CANCELLED | RESCHEDULED
--   CONFIRMED -> ATTENDED | NO_SHOW  once the meeting has started
CREATE OR REPLACE FUNCTION crm_booking_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    replaced_status text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."cancelledAt" IS NOT NULL OR NEW."rescheduledAt" IS NOT NULL OR NEW."outcomeAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_BOOKING_FRESH: a booking starts at version 1, neither ended nor attended';
        END IF;
        IF NEW."status" = 'HELD' THEN
            IF NEW."rescheduledFromId" IS NOT NULL OR NEW."confirmedAt" IS NOT NULL THEN
                RAISE EXCEPTION 'CRM_BOOKING_FRESH: a hold is a seller''s new booking';
            END IF;
            IF NEW."holdExpiresAt" <= clock_timestamp() AT TIME ZONE 'UTC' THEN
                RAISE EXCEPTION 'CRM_BOOKING_HOLD_EXPIRED: a hold is written before it expires';
            END IF;
            RETURN NEW;
        END IF;
        IF NEW."status" = 'CONFIRMED' AND NEW."rescheduledFromId" IS NOT NULL AND NEW."confirmedAt" IS NOT NULL THEN
            SELECT "status"::text INTO replaced_status FROM "CrmBooking"
                WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."rescheduledFromId";
            IF replaced_status IS DISTINCT FROM 'RESCHEDULED' THEN
                RAISE EXCEPTION 'CRM_BOOKING_FRESH: a rescheduled booking replaces one that was just rescheduled';
            END IF;
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'CRM_BOOKING_FRESH: a booking is written HELD, or CONFIRMED by a reschedule';
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."scheduleId" IS DISTINCT FROM OLD."scheduleId"
       OR NEW."hostUserId" IS DISTINCT FROM OLD."hostUserId" OR NEW."personId" IS DISTINCT FROM OLD."personId"
       OR NEW."startsAt" IS DISTINCT FROM OLD."startsAt" OR NEW."endsAt" IS DISTINCT FROM OLD."endsAt"
       OR NEW."blockedFrom" IS DISTINCT FROM OLD."blockedFrom" OR NEW."blockedUntil" IS DISTINCT FROM OLD."blockedUntil"
       OR NEW."timeZone" IS DISTINCT FROM OLD."timeZone" OR NEW."holdExpiresAt" IS DISTINCT FROM OLD."holdExpiresAt"
       OR NEW."rescheduledFromId" IS DISTINCT FROM OLD."rescheduledFromId" OR NEW."commandId" IS DISTINCT FROM OLD."commandId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_BOOKING_FROZEN: a booking''s time, host, person, hold and command are never changed';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_BOOKING_VERSION: every change moves the version by one';
    END IF;
    IF OLD."status" = 'HELD' AND NEW."status" = 'CONFIRMED' THEN
        IF OLD."holdExpiresAt" <= clock_timestamp() AT TIME ZONE 'UTC' THEN
            RAISE EXCEPTION 'CRM_BOOKING_HOLD_EXPIRED: a hold is confirmed only before it expires';
        END IF;
    ELSIF OLD."status" = 'HELD' AND NEW."status" = 'EXPIRED' THEN
        IF OLD."holdExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' THEN
            RAISE EXCEPTION 'CRM_BOOKING_HOLD_STANDS: a hold expires only once it has lapsed';
        END IF;
    ELSIF OLD."status" IN ('HELD', 'CONFIRMED') AND NEW."status" = 'CANCELLED' THEN
        NULL;
    ELSIF OLD."status" = 'CONFIRMED' AND NEW."status" = 'RESCHEDULED' THEN
        NULL;
    ELSIF OLD."status" = 'CONFIRMED' AND NEW."status" IN ('ATTENDED', 'NO_SHOW') THEN
        IF OLD."startsAt" > clock_timestamp() AT TIME ZONE 'UTC' THEN
            RAISE EXCEPTION 'CRM_BOOKING_NOT_STARTED: an outcome is recorded once the meeting has started';
        END IF;
    ELSE
        RAISE EXCEPTION 'CRM_BOOKING_STATUS: a booking moves % to % never', OLD."status", NEW."status";
    END IF;
    IF NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt" AND NOT (OLD."status" = 'HELD' AND NEW."status" = 'CONFIRMED') THEN
        RAISE EXCEPTION 'CRM_BOOKING_FROZEN: a confirmation is stamped once, by the confirmation';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_booking_guard ON "CrmBooking";
CREATE TRIGGER crm_booking_guard
    BEFORE INSERT OR UPDATE ON "CrmBooking"
    FOR EACH ROW EXECUTE FUNCTION crm_booking_guard();

-- ─── A link is used once, or revoked unused ────────────────────────────────
CREATE OR REPLACE FUNCTION crm_booking_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."usedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_BOOKING_LINK_FRESH: a link starts unused';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'usedAt' - 'revokedAt' - 'revokedByUserId') <> (to_jsonb(OLD) - 'usedAt' - 'revokedAt' - 'revokedByUserId') THEN
        RAISE EXCEPTION 'CRM_BOOKING_LINK_FROZEN: a link only becomes used or revoked';
    END IF;
    IF OLD."usedAt" IS NOT NULL OR OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_BOOKING_LINK_SPENT: a used or revoked link is final';
    END IF;
    IF NEW."usedAt" IS NOT NULL AND OLD."expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC' THEN
        RAISE EXCEPTION 'CRM_BOOKING_LINK_EXPIRED: a link is used only before it expires';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_booking_link_guard ON "CrmBookingLink";
CREATE TRIGGER crm_booking_link_guard
    BEFORE INSERT OR UPDATE ON "CrmBookingLink"
    FOR EACH ROW EXECUTE FUNCTION crm_booking_link_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmBookingSchedule", "CrmBooking", "CrmBookingLink" TO app_user;
        REVOKE DELETE ON "CrmBookingSchedule", "CrmBooking", "CrmBookingLink" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmBookingSchedule', 'CrmBooking', 'CrmBookingLink'] LOOP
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
