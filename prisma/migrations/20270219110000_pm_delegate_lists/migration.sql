-- Islestone module 6.3b, lists: an item's agent where items are listed, in the
-- `pm` schema. One nullable column on `DelegateSession` and two partial
-- indexes; no table is rewritten.

-- ─── 1) Since when a session waits for an answer ──────────────────
-- "An agent asks you" lists the oldest question first, page by page, so the
-- order must be a column. The first question nobody has answered counts: one
-- more while it waits does not move the item back. A trigger writes it, not the
-- callers, so a release that knows no such column writes it as well.
ALTER TABLE "pm"."DelegateSession" ADD COLUMN "waitsSince" TIMESTAMP(3);

UPDATE "pm"."DelegateSession" s
   SET "waitsSince" = COALESCE(
       (SELECT min(q."createdAt")
          FROM "pm"."DelegateEntry" q
         WHERE q."tenantId" = s."tenantId" AND q."sessionId" = s."id" AND q."kind" = 'QUESTION'
           AND q."seq" > COALESCE(
               (SELECT max(p."seq")
                  FROM "pm"."DelegateEntry" p
                 WHERE p."tenantId" = s."tenantId" AND p."sessionId" = s."id" AND p."kind" = 'PROMPT'), 0)),
       s."lastSignAt")
 WHERE s."status" = 'AWAITING_INPUT';

CREATE OR REPLACE FUNCTION "pm"."delegate_session_waits_since"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    NEW."waitsSince" := CASE WHEN NEW."status" = 'AWAITING_INPUT' THEN clock_timestamp() AT TIME ZONE 'UTC' END;
    RETURN NEW;
END;
$$;

CREATE TRIGGER delegate_session_waits_since
    BEFORE UPDATE ON "pm"."DelegateSession"
    FOR EACH ROW
    WHEN (OLD."status" IS DISTINCT FROM NEW."status")
    EXECUTE FUNCTION "pm"."delegate_session_waits_since"();

ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_waits_since"
    CHECK (("status" = 'AWAITING_INPUT') = ("waitsSince" IS NOT NULL));

-- The workspace's open questions, the oldest first. The predicate names the
-- time, not the status: Prisma binds an enum as a cast of a text parameter,
-- which the planner cannot prove a partial index's predicate from.
CREATE INDEX "DelegateSession_awaiting" ON "pm"."DelegateSession"("tenantId", "waitsSince", "id")
    WHERE "waitsSince" IS NOT NULL;

-- ─── 2) The items an agent is on ──────────────────────────────────
-- The filter "Delegate" (an agent, or any), in the list's manual order, and the
-- agents items name. Few items have one, so the index holds those alone.
CREATE INDEX "WorkItem_delegated" ON "pm"."WorkItem"("tenantId", "delegateAgentId", "sortKey", "id")
    WHERE "delegateAgentId" IS NOT NULL;
