-- Islestone module 6.3c: an agent session whose agent runs here, in the `pm`
-- schema. Four columns on `DelegateSession`, one partial index, four more
-- reasons a session may end for, and the trigger that knows the columns. The
-- two columns that are not nullable have a constant default, so no table is
-- rewritten; every session there is belongs to an agent that runs elsewhere,
-- which is what the defaults say. A release that knows no such column goes on
-- writing sessions of that kind.

-- ─── 1) Columns ───────────────────────────────────────────────────
ALTER TABLE "pm"."DelegateSession"
    ADD COLUMN "runsHere" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "runRequestId" TEXT,
    ADD COLUMN "runGivenSeq" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "startRefusal" TEXT;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
-- Each holds for every existing row; NOT VALID and VALIDATE keep the scan from
-- holding writers off.
--
-- Only an agent that runs here has a run. While a question waits for a person
-- no run is asked for, and a run is given entries there are.
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_runs"
    CHECK (("runsHere" OR ("runRequestId" IS NULL AND "runGivenSeq" = 0 AND "startRefusal" IS NULL))
       AND ("runRequestId" IS NULL OR "status" <> 'AWAITING_INPUT')
       AND "runGivenSeq" >= 0 AND "runGivenSeq" <= "lastSeq") NOT VALID;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_runs";
-- `MODULE_RUN_REFUSALS`. A full house (BUSY) passes by itself; any other one is
-- why the session ended.
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_start_refusal"
    CHECK (("startRefusal" IS NULL OR "startRefusal" IN ('NOT_ALLOWED', 'NOT_RUNNABLE', 'TEXT_REFUSED', 'BUDGET', 'BUSY', 'OTHER'))
       AND ("startRefusal" IS NOT NULL AND "startRefusal" <> 'BUSY') = ("endReason" IS NOT NULL AND "endReason" = 'NOT_STARTED')) NOT VALID;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_start_refusal";

ALTER TABLE "pm"."DelegateSession" DROP CONSTRAINT "DelegateSession_end_reason";
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_end_reason"
    CHECK ("endReason" IS NULL
        OR ("status" = 'COMPLETE' AND "endReason" IN
            ('FINISHED', 'ENDED_BY_PERSON', 'DELEGATE_CHANGED', 'ASSIGNEE_CHANGED', 'ASSIGNEE_REMOVED', 'ITEM_CLOSED', 'ITEM_DELETED'))
        OR ("status" = 'ERROR' AND "endReason" IN
            ('AGENT_FAILED', 'KILLED', 'AGENT_NOT_ACTIVE', 'STARTER_NOT_AUTHORISED'))
        OR ("status" = 'ERROR' AND "runsHere" AND "endReason" IN
            ('NOT_STARTED', 'RUN_FAILED', 'RUN_STOPPED', 'ANSWER_WITHHELD'))
        OR ("status" = 'STALE' AND "endReason" IN ('NOT_PICKED_UP', 'SILENT'))) NOT VALID;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_end_reason";

-- ─── 3) The runs to stop ──────────────────────────────────────────
-- An item that is closed, deleted or given to somebody else ends its session by
-- a trigger, which can stop no run. The session keeps the run's request until
-- the job has told the run to stop, so this index holds a handful of rows. The
-- predicate names the end's time, not the status (Prisma binds an enum as a
-- cast of a text parameter, from which the planner cannot prove one).
CREATE INDEX "DelegateSession_run_to_stop" ON "pm"."DelegateSession"("tenantId", "id")
    WHERE "endedAt" IS NOT NULL AND "runRequestId" IS NOT NULL;

-- ─── 4) A session's moves ─────────────────────────────────────────
-- As in `20270218100000_pm_delegate_sessions`, and: where the agent runs never
-- changes, a later run is never given less than an earlier one, and an ended
-- session lets go of its run's request, which is the one change it takes.
CREATE OR REPLACE FUNCTION "pm"."delegate_session_moves"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- The purge of its item or its workspace, by the cascade.
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'DELEGATE_SESSION_KEPT: an agent session is kept as long as its work item' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING' THEN
            RAISE EXCEPTION 'DELEGATE_SESSION_STARTS_PENDING: an agent session starts waiting for its agent' USING ERRCODE = 'check_violation';
        END IF;
        -- A live session's agent is its item's delegate, and its item is open.
        PERFORM 1 FROM "pm"."WorkItem" w
          WHERE w."id" = NEW."workItemId" AND w."tenantId" = NEW."tenantId"
            AND w."delegateAgentId" = NEW."agentId" AND w."deletedAt" IS NULL
            AND w."stateCategory" NOT IN ('DONE', 'CANCELLED');
        IF NOT FOUND THEN
            RAISE EXCEPTION 'DELEGATE_SESSION_NOT_DELEGATE: the agent is not the delegate of an open work item' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" IN ('COMPLETE', 'ERROR', 'STALE') THEN
        IF OLD."runRequestId" IS NOT NULL AND NEW."runRequestId" IS NULL
           AND to_jsonb(NEW) - 'runRequestId' = to_jsonb(OLD) - 'runRequestId' THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'DELEGATE_SESSION_ENDED: an ended agent session is never changed' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."id", NEW."tenantId", NEW."workItemId", NEW."agentId", NEW."invocation", NEW."startedByUserId", NEW."createdAt", NEW."runsHere")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."workItemId", OLD."agentId", OLD."invocation", OLD."startedByUserId", OLD."createdAt", OLD."runsHere")
       OR (OLD."pickedUpAt" IS NOT NULL AND NEW."pickedUpAt" IS DISTINCT FROM OLD."pickedUpAt")
       OR NEW."lastSeq" < OLD."lastSeq" OR NEW."runGivenSeq" < OLD."runGivenSeq" THEN
        RAISE EXCEPTION 'DELEGATE_SESSION_FIXED: what an agent session is about never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'PENDING' AND OLD."status" <> 'PENDING' THEN
        RAISE EXCEPTION 'DELEGATE_SESSION_MOVE: an agent session is picked up once' USING ERRCODE = 'check_violation';
    END IF;
    -- A question waits for a person as long as it takes.
    IF NEW."status" = 'STALE' AND OLD."status" = 'AWAITING_INPUT' THEN
        RAISE EXCEPTION 'DELEGATE_SESSION_MOVE: an agent session that waits for an answer never goes stale' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
