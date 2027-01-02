-- Employment register files (Inflect Business P32.2).
--
-- What the electronic employment record (НВРЗ, appendix 1) states about a
-- contract and no version held: its ground (field 12), the activity (21), the
-- workplace (22) and whether working time is agreed by day or by week (23).
-- NULL is "not recorded": the record is prepared, and its file names what is
-- missing. Columns only; nothing stored changes.
ALTER TABLE "ErpEmploymentContractVersion"
    ADD COLUMN "registerBasis" TEXT,
    ADD COLUMN "activityCode" TEXT,
    ADD COLUMN "workplaceCode" TEXT,
    ADD COLUMN "hoursBasis" TEXT;
ALTER TABLE "ErpEmploymentContractVersion"
    ADD CONSTRAINT "ErpEmploymentContractVersion_register_codes" CHECK (
        ("registerBasis" IS NULL OR "registerBasis" ~ '^[0-9]{3}$')
        AND ("activityCode" IS NULL OR "activityCode" ~ '^[0-9]{4}$')
        AND ("workplaceCode" IS NULL OR "workplaceCode" ~ '^[0-9]{5}$')
        AND ("hoursBasis" IS NULL OR "hoursBasis" IN ('DAY', 'WEEK'))
    );

-- A record past its term is entered only on the labour inspectorate's
-- prescription (чл. 62, ал. 4 КТ). All four are set together. Another
-- prescription may replace one: the audit trail keeps what stood before.
ALTER TABLE "ErpEmploymentEvent"
    ADD COLUMN "prescriptionNumber" TEXT,
    ADD COLUMN "prescriptionOn" DATE,
    ADD COLUMN "prescriptionByUserId" TEXT,
    ADD COLUMN "prescriptionAt" TIMESTAMP(3);
ALTER TABLE "ErpEmploymentEvent"
    ADD CONSTRAINT "ErpEmploymentEvent_prescription_whole" CHECK (
        num_nonnulls("prescriptionNumber", "prescriptionOn", "prescriptionByUserId", "prescriptionAt") IN (0, 4)
        AND ("prescriptionNumber" IS NULL OR length("prescriptionNumber") BETWEEN 1 AND 120)
    );

-- The guard as it was, with the prescription among what may still be recorded.
CREATE OR REPLACE FUNCTION erp_employment_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving constant text[] := ARRAY['status', 'correctBy', 'escalationReference', 'escalatedByUserId', 'escalatedAt', 'prescriptionNumber', 'prescriptionOn', 'prescriptionByUserId', 'prescriptionAt', 'version', 'updatedAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'OPEN' OR NEW."correctBy" IS NOT NULL OR NEW."prescriptionNumber" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_EVENT_STEP: an event starts open';
        END IF;
        IF NEW."contractVersionId" IS NOT NULL THEN
            PERFORM 1 FROM "ErpEmploymentContractVersion"
              WHERE "id" = NEW."contractVersionId" AND "employmentId" = NEW."employmentId";
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_FIXED: an event is about its own employment''s contract';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving)
       IS DISTINCT FROM (to_jsonb(OLD) - moving)
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_EVENT_FIXED: an event''s kind, dates and deadline never change';
    END IF;
    -- A correction is owed only on what the register already accepted.
    IF NEW."correctBy" IS NOT NULL AND NEW."status" <> 'REGISTERED' THEN
        RAISE EXCEPTION 'ERP_EVENT_STEP: only a registered event is owed a correction';
    END IF;
    IF OLD."escalationReference" IS NOT NULL
       AND (NEW."escalationReference", NEW."escalatedByUserId", NEW."escalatedAt")
           IS DISTINCT FROM (OLD."escalationReference", OLD."escalatedByUserId", OLD."escalatedAt") THEN
        RAISE EXCEPTION 'ERP_EVENT_FIXED: an escalation is recorded once';
    END IF;
    IF OLD."prescriptionNumber" IS NOT NULL AND NEW."prescriptionNumber" IS NULL THEN
        RAISE EXCEPTION 'ERP_EVENT_FIXED: a recorded prescription is replaced, never taken back';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
        IF OLD."status" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_EVENT_STEP: a settled event is final';
        END IF;
        IF NEW."status" = 'REGISTERED' THEN
            PERFORM 1 FROM "ErpEmploymentSubmission" WHERE "eventId" = NEW."id" AND "status" = 'ACCEPTED';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_STEP: an event is registered by an accepted record';
            END IF;
        ELSE
            -- A record that reached the register, or may have, is not undone here.
            PERFORM 1 FROM "ErpEmploymentSubmission"
              WHERE "eventId" = NEW."id" AND "status" NOT IN ('REJECTED', 'CANCELLED');
            IF FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_STEP: an event with a record under way or accepted is not cancelled';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
