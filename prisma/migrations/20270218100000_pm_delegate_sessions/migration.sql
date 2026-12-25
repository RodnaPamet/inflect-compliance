-- Islestone module 6.3a: an agent as a work item's delegate, in the `pm`
-- schema (Islestone's ADR 0003). One nullable column on `WorkItem` and two new
-- tables; no existing row changes, and nothing is written until somebody
-- delegates an item.
--
-- The rules the database holds:
--   * a delegate never stands without an assignee: a CHECK, and clearing the
--     assignee clears the delegate in the same statement;
--   * one live session per item, whichever agent holds it: a partial unique
--     index, which is the checkout;
--   * whatever changes the item ends the session: a new assignee, another
--     delegate or none, a closed or a deleted item. Eleven use cases do one of
--     these, so a trigger does it and not each of them;
--   * an ended session is never changed, and an entry never at all.

-- ─── 1) Types ─────────────────────────────────────────────────────
CREATE TYPE "pm"."DelegateSessionStatus" AS ENUM ('PENDING', 'ACTIVE', 'AWAITING_INPUT', 'COMPLETE', 'ERROR', 'STALE');
CREATE TYPE "pm"."DelegateInvocation" AS ENUM ('DELEGATION', 'MENTION', 'SCHEDULE', 'AUTOMATION');
CREATE TYPE "pm"."DelegateEntryKind" AS ENUM ('PROMPT', 'THOUGHT', 'ACTION', 'QUESTION', 'RESPONSE', 'ERROR');

-- ─── 2) The delegate ──────────────────────────────────────────────
-- A nullable column with no default: no table rewrite. The CHECK holds for
-- every existing row, all of whose delegates are NULL; NOT VALID and VALIDATE
-- keep the scan from holding writers off.
ALTER TABLE "pm"."WorkItem" ADD COLUMN "delegateAgentId" TEXT;
ALTER TABLE "pm"."WorkItem" ADD CONSTRAINT "WorkItem_delegate_needs_assignee"
    CHECK ("delegateAgentId" IS NULL OR "assigneeId" IS NOT NULL) NOT VALID;
ALTER TABLE "pm"."WorkItem" VALIDATE CONSTRAINT "WorkItem_delegate_needs_assignee";

-- ─── 3) Tables ────────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."DelegateSession" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "status" "pm"."DelegateSessionStatus" NOT NULL DEFAULT 'PENDING',
    "invocation" "pm"."DelegateInvocation" NOT NULL,
    "startedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pickedUpAt" TIMESTAMP(3),
    "lastSignAt" TIMESTAMP(3),
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "endedByUserId" TEXT,

    CONSTRAINT "DelegateSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm"."DelegateEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" "pm"."DelegateEntryKind" NOT NULL,
    "authorUserId" TEXT,
    "entryText" TEXT NOT NULL,
    "proposalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DelegateEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DelegateSession_tenantId_workItemId_createdAt_idx" ON "pm"."DelegateSession"("tenantId", "workItemId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DelegateSession_id_tenantId_key" ON "pm"."DelegateSession"("id", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "DelegateEntry_tenantId_sessionId_seq_key" ON "pm"."DelegateEntry"("tenantId", "sessionId", "seq");

-- AddForeignKey
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_workItemId_tenantId_fkey" FOREIGN KEY ("workItemId", "tenantId") REFERENCES "pm"."WorkItem"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."DelegateEntry" ADD CONSTRAINT "DelegateEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."DelegateEntry" ADD CONSTRAINT "DelegateEntry_sessionId_tenantId_fkey" FOREIGN KEY ("sessionId", "tenantId") REFERENCES "pm"."DelegateSession"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The checkout: at most one live session per item.
CREATE UNIQUE INDEX "DelegateSession_live_item" ON "pm"."DelegateSession"("tenantId", "workItemId")
    WHERE "status" IN ('PENDING', 'ACTIVE', 'AWAITING_INPUT');
-- What an agent holds, and the job's walk of a workspace's live sessions. The
-- predicate names the end's time, which says the same (`DelegateSession_ended`
-- below): Prisma binds an enum as a cast of a text parameter, from which the
-- planner cannot prove a predicate on the status.
CREATE INDEX "DelegateSession_live_agent" ON "pm"."DelegateSession"("tenantId", "agentId", "id")
    WHERE "endedAt" IS NULL;

-- ─── 4) CHECKs ────────────────────────────────────────────────────
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_ended"
    CHECK (("status" IN ('COMPLETE', 'ERROR', 'STALE')) = ("endedAt" IS NOT NULL)
       AND ("endedAt" IS NULL) = ("endReason" IS NULL));
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_end_reason"
    CHECK ("endReason" IS NULL
        OR ("status" = 'COMPLETE' AND "endReason" IN
            ('FINISHED', 'ENDED_BY_PERSON', 'DELEGATE_CHANGED', 'ASSIGNEE_CHANGED', 'ASSIGNEE_REMOVED', 'ITEM_CLOSED', 'ITEM_DELETED'))
        OR ("status" = 'ERROR' AND "endReason" IN
            ('AGENT_FAILED', 'KILLED', 'AGENT_NOT_ACTIVE', 'STARTER_NOT_AUTHORISED'))
        OR ("status" = 'STALE' AND "endReason" IN ('NOT_PICKED_UP', 'SILENT')));
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_ended_by"
    CHECK (("endedByUserId" IS NOT NULL) = ("endReason" IS NOT NULL AND "endReason" = 'ENDED_BY_PERSON'));
ALTER TABLE "pm"."DelegateSession" ADD CONSTRAINT "DelegateSession_picked_up"
    CHECK (("pickedUpAt" IS NULL) = ("lastSignAt" IS NULL)
       AND ("status" NOT IN ('ACTIVE', 'AWAITING_INPUT') OR "pickedUpAt" IS NOT NULL)
       AND ("status" <> 'PENDING' OR "pickedUpAt" IS NULL)
       AND "lastSeq" >= 0);
ALTER TABLE "pm"."DelegateEntry" ADD CONSTRAINT "DelegateEntry_author"
    CHECK (("kind" = 'PROMPT') = ("authorUserId" IS NOT NULL) AND "seq" >= 1);
ALTER TABLE "pm"."DelegateEntry" ADD CONSTRAINT "DelegateEntry_proposal"
    CHECK ("proposalId" IS NULL OR "kind" = 'ACTION');

-- ─── 5) A session's moves ─────────────────────────────────────────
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
        RAISE EXCEPTION 'DELEGATE_SESSION_ENDED: an ended agent session is never changed' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."id", NEW."tenantId", NEW."workItemId", NEW."agentId", NEW."invocation", NEW."startedByUserId", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."tenantId", OLD."workItemId", OLD."agentId", OLD."invocation", OLD."startedByUserId", OLD."createdAt")
       OR (OLD."pickedUpAt" IS NOT NULL AND NEW."pickedUpAt" IS DISTINCT FROM OLD."pickedUpAt")
       OR NEW."lastSeq" < OLD."lastSeq" THEN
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

CREATE TRIGGER delegate_session_moves
    BEFORE INSERT OR UPDATE OR DELETE ON "pm"."DelegateSession"
    FOR EACH ROW EXECUTE FUNCTION "pm"."delegate_session_moves"();

-- ─── 6) An entry is written once ──────────────────────────────────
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
       AND (NEW."id", NEW."tenantId", NEW."sessionId", NEW."seq", NEW."kind", NEW."authorUserId", NEW."proposalId", NEW."createdAt")
           IS NOT DISTINCT FROM
           (OLD."id", OLD."tenantId", OLD."sessionId", OLD."seq", OLD."kind", OLD."authorUserId", OLD."proposalId", OLD."createdAt") THEN
        -- The key rotations' re-wrap: one ciphertext for another.
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'DELEGATE_ENTRY_FROZEN: an entry of an agent session is never changed' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER delegate_entry_write_once
    BEFORE UPDATE OR DELETE ON "pm"."DelegateEntry"
    FOR EACH ROW EXECUTE FUNCTION "pm"."delegate_entry_write_once"();

-- ─── 7) The item ends its session ─────────────────────────────────
-- Nobody accountable, no delegate.
CREATE OR REPLACE FUNCTION "pm"."work_item_delegate_needs_assignee"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    NEW."delegateAgentId" := NULL;
    RETURN NEW;
END;
$$;

CREATE TRIGGER work_item_delegate_needs_assignee
    BEFORE UPDATE OF "assigneeId" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (NEW."assigneeId" IS NULL AND NEW."delegateAgentId" IS NOT NULL)
    EXECUTE FUNCTION "pm"."work_item_delegate_needs_assignee"();

CREATE OR REPLACE FUNCTION "pm"."work_item_ends_delegate_session"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    UPDATE "pm"."DelegateSession"
       SET "status" = 'COMPLETE',
           "endedAt" = clock_timestamp() AT TIME ZONE 'UTC',
           "endReason" = CASE
               WHEN NEW."deletedAt" IS NOT NULL THEN 'ITEM_DELETED'
               WHEN NEW."stateCategory" IN ('DONE', 'CANCELLED') THEN 'ITEM_CLOSED'
               WHEN NEW."assigneeId" IS NULL THEN 'ASSIGNEE_REMOVED'
               WHEN NEW."delegateAgentId" IS DISTINCT FROM OLD."delegateAgentId" THEN 'DELEGATE_CHANGED'
               ELSE 'ASSIGNEE_CHANGED'
           END
     WHERE "tenantId" = NEW."tenantId" AND "workItemId" = NEW."id"
       AND "status" IN ('PENDING', 'ACTIVE', 'AWAITING_INPUT');
    RETURN NULL;
END;
$$;

-- An item nobody delegated costs this trigger one comparison.
CREATE TRIGGER work_item_ends_delegate_session
    AFTER UPDATE OF "assigneeId", "delegateAgentId", "stateCategory", "deletedAt" ON "pm"."WorkItem"
    FOR EACH ROW
    WHEN (
        OLD."delegateAgentId" IS NOT NULL
        AND (
            OLD."assigneeId" IS DISTINCT FROM NEW."assigneeId"
            OR OLD."delegateAgentId" IS DISTINCT FROM NEW."delegateAgentId"
            OR (OLD."stateCategory" IS DISTINCT FROM NEW."stateCategory" AND NEW."stateCategory" IN ('DONE', 'CANCELLED'))
            OR (OLD."deletedAt" IS NULL AND NEW."deletedAt" IS NOT NULL)
        )
    )
    EXECUTE FUNCTION "pm"."work_item_ends_delegate_session"();

-- ─── 8) Grants and row-level security ─────────────────────────────
-- No DELETE on either: the cascade needs none, and the REVOKE is explicit
-- because the schema's default privileges give one.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."DelegateSession" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."DelegateSession" FROM app_user;
        GRANT SELECT, INSERT ON "pm"."DelegateEntry" TO app_user;
        REVOKE UPDATE, DELETE, TRUNCATE ON "pm"."DelegateEntry" FROM app_user;
    END IF;
END
$$;

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['DelegateSession', 'DelegateEntry']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL
            USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))
            WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
