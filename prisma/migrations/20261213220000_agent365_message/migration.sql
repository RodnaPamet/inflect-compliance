-- Microsoft Agent 365, Step 6b (#6341): one message Teams or Outlook delivered
-- to an agent's Entra identity, and what Inflect did with it.
--
-- Additive: one new table. A previous build neither reads nor writes it.

CREATE TABLE "Agent365Message" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "serviceUrl" TEXT NOT NULL,
    "senderObjectId" TEXT,
    "userId" TEXT,
    "outcome" TEXT NOT NULL,
    "refusalCode" TEXT,
    "runId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Agent365Message_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Agent365Message_id_tenantId_key" ON "Agent365Message"("id", "tenantId");
CREATE UNIQUE INDEX "Agent365Message_tenantId_identityId_conversationId_activityId_key"
    ON "Agent365Message"("tenantId", "identityId", "conversationId", "activityId");
CREATE UNIQUE INDEX "Agent365Message_runId_tenantId_key" ON "Agent365Message"("runId", "tenantId");
CREATE INDEX "Agent365Message_tenantId_identityId_receivedAt_idx" ON "Agent365Message"("tenantId", "identityId", "receivedAt");
CREATE INDEX "Agent365Message_identityId_tenantId_idx" ON "Agent365Message"("identityId", "tenantId");

ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_identityId_tenantId_fkey"
    FOREIGN KEY ("identityId", "tenantId") REFERENCES "AgentEntraIdentity"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_runId_tenantId_fkey"
    FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_channel_known"
    CHECK ("channel" IN ('TEAMS', 'OUTLOOK'));

ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_outcome_known"
    CHECK ("outcome" IN (
        'RECEIVED',
        'STARTED',
        'REFUSED_NOT_A_MEMBER',
        'REFUSED_AGENT_UNAVAILABLE',
        'REFUSED_NO_PROFILE',
        'REFUSED_TRIGGER_NOT_ALLOWED',
        'REFUSED_EMPTY',
        'REFUSED_TOO_LONG',
        'REFUSED_RUN'
    ));

-- A run exactly when STARTED; a refusal code exactly when REFUSED_RUN; a
-- matched member whenever the message got as far as a run being considered.
-- RECEIVED is the claim the usecase inserts before it decides anything, so a
-- redelivered activity finds the row and starts nothing.
ALTER TABLE "Agent365Message" ADD CONSTRAINT "Agent365Message_outcome_shape"
    CHECK (
        (("outcome" = 'STARTED') = ("runId" IS NOT NULL))
        AND (("outcome" = 'REFUSED_RUN') = ("refusalCode" IS NOT NULL))
        AND ("outcome" IN ('RECEIVED', 'REFUSED_NOT_A_MEMBER') OR "userId" IS NOT NULL)
    );

-- A decided message stays decided, whoever writes: only RECEIVED may move,
-- and the delivered facts never change.
CREATE OR REPLACE FUNCTION agent365_message_decided_once() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."outcome" <> 'RECEIVED' THEN
        RAISE EXCEPTION 'AGENT365_MESSAGE_DECIDED: a decided message is not changed';
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
        OR NEW."identityId" IS DISTINCT FROM OLD."identityId"
        OR NEW."channel" IS DISTINCT FROM OLD."channel"
        OR NEW."activityId" IS DISTINCT FROM OLD."activityId"
        OR NEW."conversationId" IS DISTINCT FROM OLD."conversationId"
        OR NEW."serviceUrl" IS DISTINCT FROM OLD."serviceUrl"
        OR NEW."senderObjectId" IS DISTINCT FROM OLD."senderObjectId"
        OR NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt" THEN
        RAISE EXCEPTION 'AGENT365_MESSAGE_DECIDED: what was delivered is not changed';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent365_message_decided_once ON "Agent365Message";
CREATE TRIGGER agent365_message_decided_once
    BEFORE UPDATE ON "Agent365Message"
    FOR EACH ROW
    EXECUTE FUNCTION agent365_message_decided_once();

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════
--
-- app_user writes through the one usecase: the RECEIVED claim, then its one
-- decision (the trigger above). No DELETE: the record is kept.
GRANT SELECT, INSERT, UPDATE ON "Agent365Message" TO app_user;
ALTER TABLE "Agent365Message" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Agent365Message" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Agent365Message";
CREATE POLICY tenant_isolation ON "Agent365Message"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "Agent365Message";
CREATE POLICY tenant_isolation_insert ON "Agent365Message"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "Agent365Message";
CREATE POLICY superuser_bypass ON "Agent365Message"
    USING (current_setting('role') != 'app_user');
