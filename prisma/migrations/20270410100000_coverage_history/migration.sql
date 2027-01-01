-- Coverage history: what a workspace's coverage rested on, on any date from
-- now on (owner decision, 31 December 2026; docs/reasoning/ROADMAP.md,
-- "Historical comparison"). Links between evidence, controls and requirements
-- are deleted outright and the importer overwrites a mapping's strength in
-- place, so until this record a past state could not be told.
--
-- 1) `CoverageHistoryEvent` (per workspace), `RequirementMappingRevision`
--    (global, as the mappings are) and `CoverageHistoryCapture` (one row: when
--    the record began). Ids, states and dates only.
-- 2) Append-only, by trigger and by grant. An event goes with its workspace
--    alone: by the Tenant row's cascade, or by the purge of a deleted one,
--    which names it in `app.purging_tenant` so that its own deletes are not
--    recorded. The previous image's purge names nothing: it still works, and
--    what it recorded goes the next day, since every deleted workspace past
--    its term is purged again.
-- 3) Grants (SELECT alone for app_user) and row-level security.
-- 4) The functions that write the record.
-- 5) The triggers on the five tables.
-- 6) The baseline: one row for everything that exists, then the start.
-- Each construct has a test (tests/integration/coverage-history-capture.test.ts).
--
-- A ROLLING DEPLOY. Nothing the previous image reads or writes changes; its
-- writes are recorded too, because the database records them.
--
-- NO LONG LOCK. Every part is a transaction of its own, so the BEGINs matter:
-- a table is locked against writes only while its three triggers are created,
-- one table at a time, and no two of them are held together. The baseline
-- takes no lock on the tables it reads. It can run beside writers because:
--   - a subject that already has a row is left out: its own rows say what it
--     is by now, and the record is asked about no moment before the start,
--     which is written after the baseline;
--   - a change under way while the baseline reads is not seen by it, and may
--     hold a LOWER sequence number than the baseline's row. So a baseline row
--     takes a negative id, and the change comes after it whatever the order
--     they were written in.
-- Run again after a failure half way, every statement is a no-op or finishes
-- what is missing.
--
-- NO ENDLESS WAIT. Creating a trigger waits for the writes under way on its
-- table, and every write that comes after waits behind it; the foreign key of
-- `CoverageHistoryEvent` does the same on "Tenant". So each wait ends after 60
-- seconds, the value the repo uses for a table with long transactions. Not
-- less: the app's container runs this at its start, and a migration that gives
-- up keeps it from starting until an operator has acted. Do not run it beside
-- the nightly purge, whose transaction may hold these tables for 15 minutes.
--
-- If it does give up, Prisma says "current transaction is aborted" and the
-- database's own log names the lock. End what holds the table, then
-- `prisma migrate resolve --rolled-back 20270410100000_coverage_history` and
-- start again: the second run is safe however far the first one came.
--
-- SET, not SET LOCAL: it holds over the transactions below.
SET lock_timeout = '60s';

-- ─── 1) Tables ────────────────────────────────────────────────────
BEGIN;

DO $$ BEGIN
    CREATE TYPE "public"."CoverageHistorySubject" AS ENUM ('EVIDENCE_LINK', 'REQUIREMENT_LINK', 'CONTROL', 'EVIDENCE');
EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN
    CREATE TYPE "public"."CoverageHistoryChange" AS ENUM ('BASELINE', 'ADDED', 'CHANGED', 'REMOVED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

CREATE TABLE IF NOT EXISTS "CoverageHistoryEvent" (
    "id" BIGSERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subject" "CoverageHistorySubject" NOT NULL,
    "change" "CoverageHistoryChange" NOT NULL,
    "controlId" TEXT,
    "requirementId" TEXT,
    "evidenceId" TEXT,
    "applicability" "Applicability",
    "deleted" BOOLEAN,
    "evidenceStatus" "EvidenceStatus",
    "archived" BOOLEAN,
    "expiredAt" TIMESTAMP(3),
    "retentionUntil" TIMESTAMP(3),
    "nextReviewDate" TIMESTAMP(3),
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoverageHistoryEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CoverageHistoryEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- Which ids and which picture each subject carries. A REMOVED row has no picture.
    CONSTRAINT "CoverageHistoryEvent_shape" CHECK (
        CASE "subject"
            WHEN 'EVIDENCE_LINK' THEN
                "evidenceId" IS NOT NULL AND "controlId" IS NOT NULL AND "requirementId" IS NULL
                AND "applicability" IS NULL AND "deleted" IS NULL
            WHEN 'REQUIREMENT_LINK' THEN
                "controlId" IS NOT NULL AND "requirementId" IS NOT NULL AND "evidenceId" IS NULL
                AND "deleted" IS NULL
            WHEN 'CONTROL' THEN
                "controlId" IS NOT NULL AND "requirementId" IS NULL AND "evidenceId" IS NULL
                AND ("applicability" IS NULL) = ("change" = 'REMOVED') AND ("deleted" IS NULL) = ("change" = 'REMOVED')
            WHEN 'EVIDENCE' THEN
                "evidenceId" IS NOT NULL AND "controlId" IS NULL AND "requirementId" IS NULL
                AND "applicability" IS NULL AND ("deleted" IS NULL) = ("change" = 'REMOVED')
        END
        AND ("evidenceStatus" IS NOT NULL) = ("subject" = 'EVIDENCE' AND "change" <> 'REMOVED')
        AND ("archived" IS NOT NULL) = ("subject" = 'EVIDENCE' AND "change" <> 'REMOVED')
        AND (("expiredAt" IS NULL AND "retentionUntil" IS NULL AND "nextReviewDate" IS NULL)
             OR ("subject" = 'EVIDENCE' AND "change" <> 'REMOVED'))
    ),
    CONSTRAINT "CoverageHistoryEvent_baseline_first" CHECK (("id" < 0) = ("change" = 'BASELINE'))
);

CREATE TABLE IF NOT EXISTS "RequirementMappingRevision" (
    "id" BIGSERIAL NOT NULL,
    "mappingId" TEXT NOT NULL,
    "mappingSetId" TEXT NOT NULL,
    "sourceRequirementId" TEXT NOT NULL,
    "targetRequirementId" TEXT NOT NULL,
    "change" "CoverageHistoryChange" NOT NULL,
    "strength" "MappingStrength" NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RequirementMappingRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RequirementMappingRevision_baseline_first" CHECK (("id" < 0) = ("change" = 'BASELINE'))
);

CREATE TABLE IF NOT EXISTS "CoverageHistoryCapture" (
    "id" TEXT NOT NULL DEFAULT 'CAPTURE',
    "startedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoverageHistoryCapture_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CoverageHistoryCapture_one_row" CHECK ("id" = 'CAPTURE')
);

CREATE INDEX IF NOT EXISTS "CoverageHistoryEvent_subject_idx" ON "CoverageHistoryEvent"("tenantId", "subject", "controlId", "requirementId", "evidenceId", "id");
CREATE INDEX IF NOT EXISTS "CoverageHistoryEvent_requirement_idx" ON "CoverageHistoryEvent"("tenantId", "subject", "requirementId", "controlId", "id");
CREATE INDEX IF NOT EXISTS "RequirementMappingRevision_targetRequirementId_mappingId_id_idx" ON "RequirementMappingRevision"("targetRequirementId", "mappingId", "id");

-- ─── 2) Append-only ───────────────────────────────────────────────

-- Whether this session is the purge emptying that workspace. Never so for
-- app_user, whatever it sets.
CREATE OR REPLACE FUNCTION "public"."coverage_history_purging"(p_tenant TEXT) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT current_setting('role') <> 'app_user'
       AND current_setting('app.purging_tenant', true) IS NOT DISTINCT FROM p_tenant
$$;

CREATE OR REPLACE FUNCTION "public"."coverage_history_event_append_only"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    -- The Tenant row's cascade is the only trigger that deletes here.
    IF TG_OP = 'DELETE' AND (pg_trigger_depth() > 1 OR EXISTS (
        SELECT FROM "public"."Tenant" t WHERE t."id" = OLD."tenantId" AND t."deletedAt" IS NOT NULL)) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'COVERAGE_HISTORY_APPEND_ONLY: the coverage history is never changed, and goes only with its workspace' USING ERRCODE = 'check_violation';
END;
$$;

CREATE OR REPLACE TRIGGER coverage_history_append_only
    BEFORE UPDATE OR DELETE ON "CoverageHistoryEvent"
    FOR EACH ROW EXECUTE FUNCTION "public"."coverage_history_event_append_only"();

CREATE OR REPLACE FUNCTION "public"."coverage_history_never_changes"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'COVERAGE_HISTORY_APPEND_ONLY: % is never changed and never deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$;

CREATE OR REPLACE TRIGGER coverage_history_append_only
    BEFORE UPDATE OR DELETE ON "RequirementMappingRevision"
    FOR EACH ROW EXECUTE FUNCTION "public"."coverage_history_never_changes"();
CREATE OR REPLACE TRIGGER coverage_history_append_only
    BEFORE UPDATE OR DELETE ON "CoverageHistoryCapture"
    FOR EACH ROW EXECUTE FUNCTION "public"."coverage_history_never_changes"();

-- ─── 3) Grants and row-level security ─────────────────────────────
--
-- The REVOKE is explicit because the schema's default privileges grant every
-- new table in full. The tenant policies are what admit the trigger's row from
-- an app_user session if the functions' owner is ever not a superuser: inside
-- a SECURITY DEFINER function `role` still reads app_user, so superuser_bypass
-- does not hold there.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        REVOKE ALL ON "CoverageHistoryEvent", "RequirementMappingRevision", "CoverageHistoryCapture" FROM app_user;
        REVOKE ALL ON SEQUENCE "CoverageHistoryEvent_id_seq", "RequirementMappingRevision_id_seq" FROM app_user;
        GRANT SELECT ON "CoverageHistoryEvent", "RequirementMappingRevision", "CoverageHistoryCapture" TO app_user;
    END IF;
END
$$;

ALTER TABLE "CoverageHistoryEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CoverageHistoryEvent" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "CoverageHistoryEvent";
CREATE POLICY tenant_isolation ON "CoverageHistoryEvent"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "CoverageHistoryEvent";
CREATE POLICY tenant_isolation_insert ON "CoverageHistoryEvent"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "CoverageHistoryEvent";
CREATE POLICY superuser_bypass ON "CoverageHistoryEvent"
    USING (current_setting('role') != 'app_user');

-- ─── 4) What writes the record ────────────────────────────────────
--
-- One function for each table, for its three triggers. An insert or a delete
-- is one statement for all its rows (`changed`), a cascade's included; an
-- update is one row, and its trigger's WHEN lets through only a change of what
-- is recorded, so an upsert that changes nothing writes nothing. `at` is the
-- wall clock in UTC, cut to the millisecond so that it is never ahead; the
-- order is `id`'s, and two writers of one row take turns on that row's lock.
-- SECURITY DEFINER with a pinned search_path: app_user holds no INSERT.

CREATE OR REPLACE FUNCTION "public"."coverage_history_of_evidence_link"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_at timestamp := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'UPDATE' THEN
        INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "evidenceId", "controlId", "at")
        VALUES (OLD."tenantId", 'EVIDENCE_LINK', 'REMOVED', OLD."evidenceId", OLD."controlId", v_at),
               (NEW."tenantId", 'EVIDENCE_LINK', 'ADDED', NEW."evidenceId", NEW."controlId", v_at);
        RETURN NULL;
    END IF;
    INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "evidenceId", "controlId", "at")
    SELECT c."tenantId", 'EVIDENCE_LINK',
           (CASE TG_OP WHEN 'INSERT' THEN 'ADDED' ELSE 'REMOVED' END)::"public"."CoverageHistoryChange",
           c."evidenceId", c."controlId", v_at
      FROM changed c
     WHERE TG_OP = 'INSERT' OR NOT "public"."coverage_history_purging"(c."tenantId");
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."coverage_history_of_requirement_link"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_at timestamp := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (OLD."tenantId", OLD."controlId", OLD."requirementId") = (NEW."tenantId", NEW."controlId", NEW."requirementId") THEN
            INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "requirementId", "applicability", "at")
            VALUES (NEW."tenantId", 'REQUIREMENT_LINK', 'CHANGED', NEW."controlId", NEW."requirementId", NEW."applicability", v_at);
        ELSE
            INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "requirementId", "applicability", "at")
            VALUES (OLD."tenantId", 'REQUIREMENT_LINK', 'REMOVED', OLD."controlId", OLD."requirementId", NULL, v_at),
                   (NEW."tenantId", 'REQUIREMENT_LINK', 'ADDED', NEW."controlId", NEW."requirementId", NEW."applicability", v_at);
        END IF;
        RETURN NULL;
    END IF;
    INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "requirementId", "applicability", "at")
    SELECT c."tenantId", 'REQUIREMENT_LINK',
           (CASE TG_OP WHEN 'INSERT' THEN 'ADDED' ELSE 'REMOVED' END)::"public"."CoverageHistoryChange",
           c."controlId", c."requirementId",
           CASE TG_OP WHEN 'INSERT' THEN c."applicability" END, v_at
      FROM changed c
     WHERE TG_OP = 'INSERT' OR NOT "public"."coverage_history_purging"(c."tenantId");
    RETURN NULL;
END;
$$;

-- A library control (no workspace) is recorded for nobody; one that is moved
-- into a workspace arrives there.
CREATE OR REPLACE FUNCTION "public"."coverage_history_of_control"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_at timestamp := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
    v_moved boolean;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        v_moved := OLD."tenantId" IS DISTINCT FROM NEW."tenantId";
        IF v_moved AND OLD."tenantId" IS NOT NULL THEN
            INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "at")
            VALUES (OLD."tenantId", 'CONTROL', 'REMOVED', OLD."id", v_at);
        END IF;
        IF NEW."tenantId" IS NOT NULL THEN
            INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "applicability", "deleted", "at")
            VALUES (NEW."tenantId", 'CONTROL',
                    (CASE WHEN v_moved THEN 'ADDED' ELSE 'CHANGED' END)::"public"."CoverageHistoryChange",
                    NEW."id", NEW."applicability", NEW."deletedAt" IS NOT NULL, v_at);
        END IF;
        RETURN NULL;
    END IF;
    INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "applicability", "deleted", "at")
    SELECT c."tenantId", 'CONTROL',
           (CASE TG_OP WHEN 'INSERT' THEN 'ADDED' ELSE 'REMOVED' END)::"public"."CoverageHistoryChange",
           c."id",
           CASE TG_OP WHEN 'INSERT' THEN c."applicability" END,
           CASE TG_OP WHEN 'INSERT' THEN c."deletedAt" IS NOT NULL END, v_at
      FROM changed c
     WHERE c."tenantId" IS NOT NULL
       AND (TG_OP = 'INSERT' OR NOT "public"."coverage_history_purging"(c."tenantId"));
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."coverage_history_of_evidence"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_at timestamp := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'UPDATE' THEN
        INSERT INTO "public"."CoverageHistoryEvent"
            ("tenantId", "subject", "change", "evidenceId", "evidenceStatus", "archived", "deleted", "expiredAt", "retentionUntil", "nextReviewDate", "at")
        VALUES (NEW."tenantId", 'EVIDENCE', 'CHANGED', NEW."id", NEW."status", NEW."isArchived", NEW."deletedAt" IS NOT NULL,
                NEW."expiredAt", NEW."retentionUntil", NEW."nextReviewDate", v_at);
        RETURN NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN
        INSERT INTO "public"."CoverageHistoryEvent" ("tenantId", "subject", "change", "evidenceId", "at")
        SELECT c."tenantId", 'EVIDENCE', 'REMOVED', c."id", v_at
          FROM changed c
         WHERE NOT "public"."coverage_history_purging"(c."tenantId");
        RETURN NULL;
    END IF;
    INSERT INTO "public"."CoverageHistoryEvent"
        ("tenantId", "subject", "change", "evidenceId", "evidenceStatus", "archived", "deleted", "expiredAt", "retentionUntil", "nextReviewDate", "at")
    SELECT c."tenantId", 'EVIDENCE', 'ADDED', c."id", c."status", c."isArchived", c."deletedAt" IS NOT NULL,
           c."expiredAt", c."retentionUntil", c."nextReviewDate", v_at
      FROM changed c;
    RETURN NULL;
END;
$$;

-- A mapping keeps its last strength and dates on the row that says it went.
-- Its rows are read by the requirement it lands on, so one that is pointed at
-- another requirement leaves the first and arrives at the second.
CREATE OR REPLACE FUNCTION "public"."coverage_history_of_mapping"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_at timestamp := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."targetRequirementId" <> NEW."targetRequirementId" THEN
            INSERT INTO "public"."RequirementMappingRevision"
                ("mappingId", "mappingSetId", "sourceRequirementId", "targetRequirementId", "change", "strength", "validFrom", "validTo", "at")
            VALUES (OLD."id", OLD."mappingSetId", OLD."sourceRequirementId", OLD."targetRequirementId", 'REMOVED',
                    OLD."strength", OLD."validFrom", OLD."validTo", v_at);
        END IF;
        INSERT INTO "public"."RequirementMappingRevision"
            ("mappingId", "mappingSetId", "sourceRequirementId", "targetRequirementId", "change", "strength", "validFrom", "validTo", "at")
        VALUES (NEW."id", NEW."mappingSetId", NEW."sourceRequirementId", NEW."targetRequirementId",
                (CASE WHEN OLD."targetRequirementId" = NEW."targetRequirementId" THEN 'CHANGED' ELSE 'ADDED' END)::"public"."CoverageHistoryChange",
                NEW."strength", NEW."validFrom", NEW."validTo", v_at);
        RETURN NULL;
    END IF;
    INSERT INTO "public"."RequirementMappingRevision"
        ("mappingId", "mappingSetId", "sourceRequirementId", "targetRequirementId", "change", "strength", "validFrom", "validTo", "at")
    SELECT c."id", c."mappingSetId", c."sourceRequirementId", c."targetRequirementId",
           (CASE TG_OP WHEN 'INSERT' THEN 'ADDED' ELSE 'REMOVED' END)::"public"."CoverageHistoryChange",
           c."strength", c."validFrom", c."validTo", v_at
      FROM changed c;
    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION
    "public"."coverage_history_of_evidence_link"(), "public"."coverage_history_of_requirement_link"(),
    "public"."coverage_history_of_control"(), "public"."coverage_history_of_evidence"(),
    "public"."coverage_history_of_mapping"() FROM PUBLIC;

COMMIT;

-- ─── 5) The triggers, one table at a time ─────────────────────────
--
-- No column list on the updates: `UPDATE OF` asks what the statement set, not
-- what a BEFORE trigger changed. The WHEN asks the values.

BEGIN;
CREATE OR REPLACE TRIGGER coverage_history_insert AFTER INSERT ON "EvidenceControlLink"
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_evidence_link"();
CREATE OR REPLACE TRIGGER coverage_history_delete AFTER DELETE ON "EvidenceControlLink"
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_evidence_link"();
CREATE OR REPLACE TRIGGER coverage_history_update AFTER UPDATE ON "EvidenceControlLink" FOR EACH ROW
    WHEN (OLD."tenantId" IS DISTINCT FROM NEW."tenantId"
       OR OLD."evidenceId" IS DISTINCT FROM NEW."evidenceId"
       OR OLD."controlId" IS DISTINCT FROM NEW."controlId")
    EXECUTE FUNCTION "public"."coverage_history_of_evidence_link"();
COMMIT;

BEGIN;
CREATE OR REPLACE TRIGGER coverage_history_insert AFTER INSERT ON "ControlRequirementLink"
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_requirement_link"();
CREATE OR REPLACE TRIGGER coverage_history_delete AFTER DELETE ON "ControlRequirementLink"
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_requirement_link"();
CREATE OR REPLACE TRIGGER coverage_history_update AFTER UPDATE ON "ControlRequirementLink" FOR EACH ROW
    WHEN (OLD."tenantId" IS DISTINCT FROM NEW."tenantId"
       OR OLD."controlId" IS DISTINCT FROM NEW."controlId"
       OR OLD."requirementId" IS DISTINCT FROM NEW."requirementId"
       OR OLD."applicability" IS DISTINCT FROM NEW."applicability")
    EXECUTE FUNCTION "public"."coverage_history_of_requirement_link"();
COMMIT;

BEGIN;
CREATE OR REPLACE TRIGGER coverage_history_insert AFTER INSERT ON "Control"
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_control"();
CREATE OR REPLACE TRIGGER coverage_history_delete AFTER DELETE ON "Control"
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_control"();
CREATE OR REPLACE TRIGGER coverage_history_update AFTER UPDATE ON "Control" FOR EACH ROW
    WHEN (OLD."tenantId" IS DISTINCT FROM NEW."tenantId"
       OR OLD."applicability" IS DISTINCT FROM NEW."applicability"
       OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL))
    EXECUTE FUNCTION "public"."coverage_history_of_control"();
COMMIT;

BEGIN;
CREATE OR REPLACE TRIGGER coverage_history_insert AFTER INSERT ON "Evidence"
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_evidence"();
CREATE OR REPLACE TRIGGER coverage_history_delete AFTER DELETE ON "Evidence"
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_evidence"();
CREATE OR REPLACE TRIGGER coverage_history_update AFTER UPDATE ON "Evidence" FOR EACH ROW
    WHEN (OLD."status" IS DISTINCT FROM NEW."status"
       OR OLD."isArchived" IS DISTINCT FROM NEW."isArchived"
       OR (OLD."deletedAt" IS NULL) <> (NEW."deletedAt" IS NULL)
       OR OLD."expiredAt" IS DISTINCT FROM NEW."expiredAt"
       OR OLD."retentionUntil" IS DISTINCT FROM NEW."retentionUntil"
       OR OLD."nextReviewDate" IS DISTINCT FROM NEW."nextReviewDate")
    EXECUTE FUNCTION "public"."coverage_history_of_evidence"();
COMMIT;

BEGIN;
CREATE OR REPLACE TRIGGER coverage_history_insert AFTER INSERT ON "RequirementMapping"
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_mapping"();
CREATE OR REPLACE TRIGGER coverage_history_delete AFTER DELETE ON "RequirementMapping"
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION "public"."coverage_history_of_mapping"();
CREATE OR REPLACE TRIGGER coverage_history_update AFTER UPDATE ON "RequirementMapping" FOR EACH ROW
    WHEN (OLD."sourceRequirementId" IS DISTINCT FROM NEW."sourceRequirementId"
       OR OLD."targetRequirementId" IS DISTINCT FROM NEW."targetRequirementId"
       OR OLD."strength" IS DISTINCT FROM NEW."strength"
       OR OLD."validFrom" IS DISTINCT FROM NEW."validFrom"
       OR OLD."validTo" IS DISTINCT FROM NEW."validTo")
    EXECUTE FUNCTION "public"."coverage_history_of_mapping"();
COMMIT;

RESET lock_timeout;

-- ─── 6) The baseline, then the start ──────────────────────────────
BEGIN;
INSERT INTO "CoverageHistoryEvent" ("id", "tenantId", "subject", "change", "evidenceId", "controlId", "at")
SELECT -nextval('"CoverageHistoryEvent_id_seq"'), l."tenantId", 'EVIDENCE_LINK', 'BASELINE', l."evidenceId", l."controlId",
       date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  FROM "EvidenceControlLink" l
 WHERE NOT EXISTS (SELECT 1 FROM "CoverageHistoryEvent" h
                    WHERE h."tenantId" = l."tenantId" AND h."subject" = 'EVIDENCE_LINK'
                      AND h."controlId" = l."controlId" AND h."evidenceId" = l."evidenceId");
COMMIT;

BEGIN;
INSERT INTO "CoverageHistoryEvent" ("id", "tenantId", "subject", "change", "controlId", "requirementId", "applicability", "at")
SELECT -nextval('"CoverageHistoryEvent_id_seq"'), l."tenantId", 'REQUIREMENT_LINK', 'BASELINE', l."controlId", l."requirementId", l."applicability",
       date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  FROM "ControlRequirementLink" l
 WHERE NOT EXISTS (SELECT 1 FROM "CoverageHistoryEvent" h
                    WHERE h."tenantId" = l."tenantId" AND h."subject" = 'REQUIREMENT_LINK'
                      AND h."controlId" = l."controlId" AND h."requirementId" = l."requirementId");
COMMIT;

BEGIN;
INSERT INTO "CoverageHistoryEvent" ("id", "tenantId", "subject", "change", "controlId", "applicability", "deleted", "at")
SELECT -nextval('"CoverageHistoryEvent_id_seq"'), c."tenantId", 'CONTROL', 'BASELINE', c."id", c."applicability", c."deletedAt" IS NOT NULL,
       date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  FROM "Control" c
 WHERE c."tenantId" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "CoverageHistoryEvent" h
                    WHERE h."tenantId" = c."tenantId" AND h."subject" = 'CONTROL' AND h."controlId" = c."id");
COMMIT;

BEGIN;
INSERT INTO "CoverageHistoryEvent"
    ("id", "tenantId", "subject", "change", "evidenceId", "evidenceStatus", "archived", "deleted", "expiredAt", "retentionUntil", "nextReviewDate", "at")
SELECT -nextval('"CoverageHistoryEvent_id_seq"'), e."tenantId", 'EVIDENCE', 'BASELINE', e."id", e."status", e."isArchived", e."deletedAt" IS NOT NULL,
       e."expiredAt", e."retentionUntil", e."nextReviewDate",
       date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  FROM "Evidence" e
 WHERE NOT EXISTS (SELECT 1 FROM "CoverageHistoryEvent" h
                    WHERE h."tenantId" = e."tenantId" AND h."subject" = 'EVIDENCE'
                      AND h."controlId" IS NULL AND h."requirementId" IS NULL AND h."evidenceId" = e."id");
COMMIT;

BEGIN;
INSERT INTO "RequirementMappingRevision"
    ("id", "mappingId", "mappingSetId", "sourceRequirementId", "targetRequirementId", "change", "strength", "validFrom", "validTo", "at")
SELECT -nextval('"RequirementMappingRevision_id_seq"'), m."id", m."mappingSetId", m."sourceRequirementId", m."targetRequirementId", 'BASELINE',
       m."strength", m."validFrom", m."validTo",
       date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  FROM "RequirementMapping" m
 WHERE NOT EXISTS (SELECT 1 FROM "RequirementMappingRevision" h
                    WHERE h."targetRequirementId" = m."targetRequirementId" AND h."mappingId" = m."id");
COMMIT;

BEGIN;
INSERT INTO "CoverageHistoryCapture" ("id", "startedAt")
VALUES ('CAPTURE', date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC'))
ON CONFLICT ("id") DO NOTHING;
COMMIT;
