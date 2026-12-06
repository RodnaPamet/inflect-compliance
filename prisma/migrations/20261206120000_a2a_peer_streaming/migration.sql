-- A2A streaming (#6123, owner decision 2026-12-06): a pinned peer may ask for
-- a task's progress as a stream, `message/stream` to start one and
-- `tasks/resubscribe` to follow one it started.
--
-- The kept TASK message may name either. The CHECK is widened, never
-- loosened: a TASK still names one of a closed set of methods, and a RESULT
-- still names none. Each streamed event's receipt is a RESULT and needs no
-- change. No existing row changes; every one satisfies the new expression as
-- it satisfied the old.

ALTER TABLE "PeerAgentMessage" DROP CONSTRAINT "PeerAgentMessage_kind_shape";

ALTER TABLE "PeerAgentMessage" ADD CONSTRAINT "PeerAgentMessage_kind_shape"
    CHECK (
        ("kind" = 'TASK'
            AND "method" IN ('message/send', 'tasks/get', 'tasks/list', 'message/stream', 'tasks/resubscribe')
            AND "relatesToMessageId" IS NULL)
        OR ("kind" = 'RESULT' AND "method" IS NULL AND "relatesToMessageId" IS NOT NULL)
    );
