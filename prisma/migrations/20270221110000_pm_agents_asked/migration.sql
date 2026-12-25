-- Islestone module 6.3d: an agent asked by a mention in a comment or by an automation
-- rule, in the `pm` schema. Three nullable columns, their CHECKs and one partial
-- index, and the two triggers that know the columns. No table is rewritten, and a
-- release that knows no such column goes on writing what it wrote.

-- ─── 1) Columns ───────────────────────────────────────────────────
ALTER TABLE "pm"."PmAutomationRule" ADD COLUMN "asksAsUserId" TEXT;
ALTER TABLE "pm"."DelegateSession" ADD COLUMN "startedByRuleId" TEXT;
ALTER TABLE "pm"."DelegateEntry" ADD COLUMN "commentId" TEXT;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
-- Each holds for every existing row; NOT VALID and VALIDATE keep the scan from
-- holding writers off.
--
-- A rule that hands work to an agent names the person whose rights the agent works
-- with. One way only: a release that knows no such column may give the rule another
-- action and leave the name behind. As text, since the value is one migration old.
ALTER TABLE "pm"."PmAutomationRule" ADD CONSTRAINT "PmAutomationRule_asks_as"
    CHECK ("actionType"::text <> 'HAND_TO_AGENT' OR "asksAsUserId" IS NOT NULL) NOT VALID;
ALTER TABLE "pm"."PmAutomationRule" VALIDATE CONSTRAINT "PmAutomationRule_asks_as";
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_started_by_rule"
    CHECK (("startedByRuleId" IS NOT NULL) = ("invocation" = 'AUTOMATION')) NOT VALID;
ALTER TABLE "pm"."DelegateSession" VALIDATE CONSTRAINT "DelegateSession_started_by_rule";
ALTER TABLE "pm"."DelegateEntry" ADD CONSTRAINT "DelegateEntry_comment"
    CHECK ("commentId" IS NULL OR "kind" = 'PROMPT') NOT VALID;
ALTER TABLE "pm"."DelegateEntry" VALIDATE CONSTRAINT "DelegateEntry_comment";

-- ─── 3) A comment asks one agent, once ────────────────────────────
CREATE UNIQUE INDEX "DelegateEntry_comment_once" ON "pm"."DelegateEntry"("tenantId", "commentId")
    WHERE "commentId" IS NOT NULL;

-- ─── 4) What never changes ────────────────────────────────────────
-- As in `20270220110000_pm_delegate_runs`, and: nor does the rule that started a session.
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
    IF (NEW."id", NEW."tenantId", NEW."workItemId", NEW."agentId", NEW."invocation", NEW."startedByUserId", NEW."createdAt", NEW."runsHere", NEW."startedByRuleId")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."workItemId", OLD."agentId", OLD."invocation", OLD."startedByUserId", OLD."createdAt", OLD."runsHere", OLD."startedByRuleId")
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

-- As in `20270218100000_pm_delegate_sessions`, and: nor does the comment an entry came in.
CREATE OR REPLACE FUNCTION "pm"."delegate_entry_write_once"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 OR "pm"."purging_deleted_workspace"(OLD."tenantId") THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'DELEGATE_ENTRY_KEPT: an entry is kept as long as its agent session' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."entryText" IS DISTINCT FROM OLD."entryText"
       AND OLD."entryText" ~ '^v[0-9]+:' AND NEW."entryText" ~ '^v[0-9]+:'
       AND (NEW."id", NEW."tenantId", NEW."sessionId", NEW."seq", NEW."kind", NEW."authorUserId", NEW."proposalId", NEW."commentId", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."sessionId", OLD."seq", OLD."kind", OLD."authorUserId", OLD."proposalId", OLD."commentId", OLD."createdAt") THEN
        -- The key rotations' re-wrap: one ciphertext for another.
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'DELEGATE_ENTRY_FROZEN: an entry of an agent session is never changed' USING ERRCODE = 'check_violation';
END;
$$;
