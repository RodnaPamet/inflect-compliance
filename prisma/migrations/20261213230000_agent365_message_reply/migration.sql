-- Microsoft Agent 365, Step 6c (#6341): the reply a Teams or Outlook message
-- gets, queued by the database and sent by the `agent-365-message-reply` job.
--
--   1. Agent365MessageReply: one reply per message. Written ONLY by the two
--      triggers below, so no writer of a message's decision or of a run's status
--      can miss one; settled by the job.
--        REFUSAL  the message was refused (not a member, no profile, ...): a
--                 fixed sentence for its outcome.
--        ANSWER   the message's run settled: the answer, scanned, a note of the
--                 run's proposals and a link to the run.
--   2. Nothing in a reply row is text: the job composes the text when it sends,
--      from the run's own stored rows, and keeps only an outcome code.
--
-- Additive only: a new table, two trigger functions, three triggers. A previous
-- build never reads the table, and the job that sends sends nothing while the
-- source constant `AGENT365_REPLIES_ACTIVE` is false (owner decision
-- 2026-12-13: built switched off until a live Frontier tenant proves it). A
-- rolling deploy is safe both ways.

CREATE TABLE "Agent365MessageReply" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcomeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "Agent365MessageReply_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Agent365MessageReply_id_tenantId_key" ON "Agent365MessageReply"("id", "tenantId");
CREATE UNIQUE INDEX "Agent365MessageReply_messageId_tenantId_key" ON "Agent365MessageReply"("messageId", "tenantId");
CREATE INDEX "Agent365MessageReply_status_nextAttemptAt_idx" ON "Agent365MessageReply"("status", "nextAttemptAt");
CREATE INDEX "Agent365MessageReply_tenantId_status_nextAttemptAt_idx" ON "Agent365MessageReply"("tenantId", "status", "nextAttemptAt");

ALTER TABLE "Agent365MessageReply" ADD CONSTRAINT "Agent365MessageReply_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365MessageReply" ADD CONSTRAINT "Agent365MessageReply_messageId_tenantId_fkey"
    FOREIGN KEY ("messageId", "tenantId") REFERENCES "Agent365Message"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A closed set of kinds and statuses; PENDING and only PENDING is unsettled.
ALTER TABLE "Agent365MessageReply" ADD CONSTRAINT "Agent365MessageReply_kind_known"
    CHECK ("kind" IN ('ANSWER', 'REFUSAL'));
ALTER TABLE "Agent365MessageReply" ADD CONSTRAINT "Agent365MessageReply_status_known"
    CHECK ("status" IN ('PENDING', 'SENT', 'HELD', 'EXPIRED', 'REFUSED', 'REJECTED', 'FAILED', 'CANCELLED'));
ALTER TABLE "Agent365MessageReply" ADD CONSTRAINT "Agent365MessageReply_settled_shape"
    CHECK (
        "attempts" >= 0
        AND (("status" = 'PENDING') = ("settledAt" IS NULL))
        AND ("status" = 'PENDING' OR "status" = 'SENT' OR "outcomeReason" IS NOT NULL)
    );

-- ═══════════════════════════════════════════════════════════════════
--  The triggers: a decided message, and a message run that settled
-- ═══════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER, so the reads see their rows whatever context the writer
-- holds: a run's status is written by the worker, the reaper and an operator's
-- Abort, and a writer without `app.tenant_id` would otherwise see no message
-- and the reply would be lost silently (the lesson of #5187, as for
-- `a2a_push_enqueue` and `agent365_telemetry_enqueue`). Each reads only the
-- row's own tenant and writes only into it. One reply per message: a second
-- write inserts nothing.

-- A message leaving RECEIVED: a refusal is replied to at once; a started run
-- that has ALREADY settled (a worker faster than the decision's own write) is
-- answered now, because the run's trigger fired before the message named it.
CREATE OR REPLACE FUNCTION agent365_message_reply_on_decision() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW."outcome" <> 'STARTED' THEN
        INSERT INTO "Agent365MessageReply" ("id", "tenantId", "messageId", "kind", "status", "nextAttemptAt", "createdAt")
        VALUES ('a3r_' || replace(gen_random_uuid()::text, '-', ''), NEW."tenantId", NEW."id", 'REFUSAL', 'PENDING',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT ("messageId", "tenantId") DO NOTHING;
    ELSIF EXISTS (
        SELECT 1 FROM "WorkflowRun" r
         WHERE r."id" = NEW."runId" AND r."tenantId" = NEW."tenantId"
           AND r."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    ) THEN
        INSERT INTO "Agent365MessageReply" ("id", "tenantId", "messageId", "kind", "status", "nextAttemptAt", "createdAt")
        VALUES ('a3r_' || replace(gen_random_uuid()::text, '-', ''), NEW."tenantId", NEW."id", 'ANSWER', 'PENDING',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT ("messageId", "tenantId") DO NOTHING;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS agent365_message_reply_decided ON "Agent365Message";
CREATE TRIGGER agent365_message_reply_decided
    AFTER UPDATE OF "outcome" ON "Agent365Message"
    FOR EACH ROW
    WHEN (OLD."outcome" = 'RECEIVED' AND NEW."outcome" <> 'RECEIVED')
    EXECUTE FUNCTION agent365_message_reply_on_decision();

-- A run that settled, and that a message started: the answer.
CREATE OR REPLACE FUNCTION agent365_message_reply_on_run_settled() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO "Agent365MessageReply" ("id", "tenantId", "messageId", "kind", "status", "nextAttemptAt", "createdAt")
    SELECT 'a3r_' || replace(gen_random_uuid()::text, '-', ''), m."tenantId", m."id", 'ANSWER', 'PENDING',
           CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "Agent365Message" m
     WHERE m."runId" = NEW."id" AND m."tenantId" = NEW."tenantId" AND m."outcome" = 'STARTED'
    ON CONFLICT ("messageId", "tenantId") DO NOTHING;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS workflow_run_agent365_message_reply ON "WorkflowRun";
CREATE TRIGGER workflow_run_agent365_message_reply
    AFTER UPDATE OF "status" ON "WorkflowRun"
    FOR EACH ROW
    WHEN (
        OLD."status" IS DISTINCT FROM NEW."status"
        AND NEW."agentId" IS NOT NULL
        AND NEW."status"::text IN ('COMPLETED', 'ABORTED', 'FAILED', 'EMPTY_CATALOGUE')
    )
    EXECUTE FUNCTION agent365_message_reply_on_run_settled();

DO $$
BEGIN
    IF (SELECT count(*) FROM pg_proc
         WHERE proname IN ('agent365_message_reply_on_decision', 'agent365_message_reply_on_run_settled')
           AND pronamespace = 'public'::regnamespace
           AND prosecdef) <> 2 THEN
        RAISE EXCEPTION '#6341: the Agent 365 reply triggers must be SECURITY DEFINER';
    END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════
--
-- app_user may read and settle a reply. It may not insert one, which only the
-- triggers do, or delete one: the message's cascade and the tenant purge
-- remove them.
-- The default privileges grant every new table in full, so the two this role
-- must not hold are taken away by name.
GRANT SELECT, UPDATE ON "Agent365MessageReply" TO app_user;
REVOKE INSERT, DELETE ON "Agent365MessageReply" FROM app_user;

ALTER TABLE "Agent365MessageReply" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent365MessageReply" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON "Agent365MessageReply";
CREATE POLICY tenant_isolation ON "Agent365MessageReply"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Agent365MessageReply";
CREATE POLICY tenant_isolation_insert ON "Agent365MessageReply"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Agent365MessageReply";
CREATE POLICY superuser_bypass ON "Agent365MessageReply"
    USING (current_setting('role') != 'app_user');
