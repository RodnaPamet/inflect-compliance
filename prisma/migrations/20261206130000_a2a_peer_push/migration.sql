-- A2A push notifications (#6123, PR 2; owner decisions 2026-12-06).
--
--   1. PeerAgent."pushUrl": the ONE address a pinned peer receives pushes at,
--      set with the register key. https only, here and at save.
--   2. A2aPushSubscription: a peer's push config for one task it started.
--   3. A2aPushDelivery: one push to send, written by the trigger below on every
--      status change of a run with a subscription, so no writer of a run's
--      status can miss one; sent by the `a2a-push-delivery` job every minute.
--   4. The kept TASK message may name the four push-config methods. The CHECK
--      is widened, never loosened.
--
-- ADDITIVE ONLY: a nullable column, two new tables, a trigger that writes only
-- into a new table, and a CHECK that admits more. Old containers never read the
-- new column or tables, and no run has a subscription until new code writes
-- one, so the trigger does nothing for them. A rolling deploy is safe both ways.

ALTER TABLE "PeerAgent" ADD COLUMN "pushUrl" TEXT;
ALTER TABLE "PeerAgent" ADD CONSTRAINT "PeerAgent_push_url_https"
    CHECK ("pushUrl" IS NULL OR ("pushUrl" LIKE 'https://%' AND length("pushUrl") <= 2048));

-- CreateTable
CREATE TABLE "A2aPushSubscription" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "peerId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "configId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "notificationToken" TEXT,
    "setByMessageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "A2aPushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "A2aPushDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "runStatus" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "A2aPushDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "A2aPushSubscription_id_tenantId_key" ON "A2aPushSubscription"("id", "tenantId");
CREATE UNIQUE INDEX "A2aPushSubscription_tenantId_runId_key" ON "A2aPushSubscription"("tenantId", "runId");
CREATE INDEX "A2aPushSubscription_tenantId_peerId_idx" ON "A2aPushSubscription"("tenantId", "peerId");

CREATE INDEX "A2aPushDelivery_deliveredAt_failedAt_nextAttemptAt_idx"
    ON "A2aPushDelivery"("deliveredAt", "failedAt", "nextAttemptAt");
CREATE INDEX "A2aPushDelivery_tenantId_subscriptionId_createdAt_idx"
    ON "A2aPushDelivery"("tenantId", "subscriptionId", "createdAt");

-- AddForeignKey
ALTER TABLE "A2aPushSubscription" ADD CONSTRAINT "A2aPushSubscription_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "A2aPushSubscription" ADD CONSTRAINT "A2aPushSubscription_peerId_tenantId_fkey"
    FOREIGN KEY ("peerId", "tenantId") REFERENCES "PeerAgent"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "A2aPushSubscription" ADD CONSTRAINT "A2aPushSubscription_runId_tenantId_fkey"
    FOREIGN KEY ("runId", "tenantId") REFERENCES "WorkflowRun"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "A2aPushDelivery" ADD CONSTRAINT "A2aPushDelivery_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "A2aPushDelivery" ADD CONSTRAINT "A2aPushDelivery_subscriptionId_tenantId_fkey"
    FOREIGN KEY ("subscriptionId", "tenantId") REFERENCES "A2aPushSubscription"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═══════════════════════════════════════════════════════════════════
--  Shapes the application must not be the only thing enforcing
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE "A2aPushSubscription" ADD CONSTRAINT "A2aPushSubscription_shape"
    CHECK (
        "url" LIKE 'https://%'
        AND length(btrim("configId")) > 0
        AND length(btrim("setByMessageId")) > 0
    );

-- A push is pending, delivered or given up, never two of them; a give-up says why.
ALTER TABLE "A2aPushDelivery" ADD CONSTRAINT "A2aPushDelivery_outcome_shape"
    CHECK (
        "attempts" >= 0
        AND NOT ("deliveredAt" IS NOT NULL AND "failedAt" IS NOT NULL)
        AND (("failedAt" IS NULL) = ("failReason" IS NULL))
    );

-- ═══════════════════════════════════════════════════════════════════
--  The trigger: every status change of a subscribed run is a push
-- ═══════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER, so the subscription read sees the row whatever context the
-- writer of the status holds: a tenant write runs as app_user under FORCE RLS,
-- and a writer without `app.tenant_id` (a cross-tenant job) would otherwise see
-- no subscription and the push would be lost silently (the lesson of #5187).
-- It reads only the subscription of the run being updated, in that run's own
-- tenant, and writes only into that tenant's rows.
CREATE OR REPLACE FUNCTION a2a_push_enqueue() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO "A2aPushDelivery" ("id", "tenantId", "subscriptionId", "runStatus", "nextAttemptAt", "createdAt")
    SELECT 'apd_' || replace(gen_random_uuid()::text, '-', ''), s."tenantId", s."id", NEW."status"::text,
           CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "A2aPushSubscription" s
     WHERE s."runId" = NEW."id" AND s."tenantId" = NEW."tenantId";
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS workflow_run_a2a_push ON "WorkflowRun";
CREATE TRIGGER workflow_run_a2a_push
    AFTER UPDATE OF "status" ON "WorkflowRun"
    FOR EACH ROW
    WHEN (OLD."status" IS DISTINCT FROM NEW."status" AND NEW."inboundPeerId" IS NOT NULL)
    EXECUTE FUNCTION a2a_push_enqueue();

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc
         WHERE proname = 'a2a_push_enqueue'
           AND pronamespace = 'public'::regnamespace
           AND prosecdef
    ) THEN
        RAISE EXCEPTION '#6123: a2a_push_enqueue must be SECURITY DEFINER';
    END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════
--  The kept TASK message may name the push-config methods
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE "PeerAgentMessage" DROP CONSTRAINT "PeerAgentMessage_kind_shape";

ALTER TABLE "PeerAgentMessage" ADD CONSTRAINT "PeerAgentMessage_kind_shape"
    CHECK (
        ("kind" = 'TASK'
            AND "method" IN (
                'message/send', 'tasks/get', 'tasks/list', 'message/stream', 'tasks/resubscribe',
                'tasks/pushNotificationConfig/set', 'tasks/pushNotificationConfig/get',
                'tasks/pushNotificationConfig/list', 'tasks/pushNotificationConfig/delete',
                'agent/getAuthenticatedExtendedCard'
            )
            AND "relatesToMessageId" IS NULL)
        OR ("kind" = 'RESULT' AND "method" IS NULL AND "relatesToMessageId" IS NOT NULL)
    );

-- ═══════════════════════════════════════════════════════════════════
--  Row-level security
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE "A2aPushSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "A2aPushSubscription" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "A2aPushSubscription";
CREATE POLICY tenant_isolation ON "A2aPushSubscription"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "A2aPushSubscription";
CREATE POLICY tenant_isolation_insert ON "A2aPushSubscription"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "A2aPushSubscription";
CREATE POLICY superuser_bypass ON "A2aPushSubscription"
    USING (current_setting('role') != 'app_user');

ALTER TABLE "A2aPushDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "A2aPushDelivery" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "A2aPushDelivery";
CREATE POLICY tenant_isolation ON "A2aPushDelivery"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "A2aPushDelivery";
CREATE POLICY tenant_isolation_insert ON "A2aPushDelivery"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "A2aPushDelivery";
CREATE POLICY superuser_bypass ON "A2aPushDelivery"
    USING (current_setting('role') != 'app_user');

-- ═══════════════════════════════════════════════════════════════════
--  Grants
-- ═══════════════════════════════════════════════════════════════════
--
-- Stated, not left to the default privileges: the product sets, replaces and
-- deletes a subscription (the peer's set and delete), and the sweep marks a
-- push sent or given up and removes settled ones after a week.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "A2aPushSubscription" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "A2aPushDelivery" TO app_user;
    END IF;
END
$$;
