-- A2A tasks/list (#6122, owner decisions 2026-12-05): a pinned peer may list
-- the tasks it started here, thirty days back, paged, state only.
--
-- 1. The kept TASK message may name `tasks/list`. The CHECK is widened, never
--    loosened: a TASK still names one of a closed set of methods, and a RESULT
--    still names none. No existing row changes; every one satisfies the new
--    expression as it satisfied the old.
--
-- 2. The list reads a peer's runs by (tenant, peer, startedAt), newest first.
--    No index named the peer, so the read would have walked the tenant's whole
--    run history. Not CONCURRENTLY: a migration runs in a transaction, and
--    WorkflowRun is a modest table.

ALTER TABLE "PeerAgentMessage" DROP CONSTRAINT "PeerAgentMessage_kind_shape";

ALTER TABLE "PeerAgentMessage" ADD CONSTRAINT "PeerAgentMessage_kind_shape"
    CHECK (
        ("kind" = 'TASK' AND "method" IN ('message/send', 'tasks/get', 'tasks/list') AND "relatesToMessageId" IS NULL)
        OR ("kind" = 'RESULT' AND "method" IS NULL AND "relatesToMessageId" IS NOT NULL)
    );

CREATE INDEX "WorkflowRun_tenantId_inboundPeerId_startedAt_idx"
    ON "WorkflowRun"("tenantId", "inboundPeerId", "startedAt");
