-- Canvas Phase 5.1 (docs/ai-architecture/langflow.md, owner decisions
-- 2026-12-10) — A DRAWN CHECKPOINT PARKS THE RUN.
--
-- A Tool Runner run that reaches a flow's checkpoint calls the engine's
-- `checkpoint` tool and parks at AWAITING_APPROVAL exactly as a deferred tool
-- call does (Step 2f): the conversation is stored, sealed and encrypted, and
-- the run continues THE SAME CONVERSATION once a person decides. The decision
-- is the run page's Resume (approve) or Abort (reject), not a proposal, so a
-- checkpoint is a second KIND of `WorkflowRunDeferral` that waits on no
-- proposal: `proposalId` is NULL and `checkpointKey` names the flow's node.
--
-- ADDITIVE. Every existing row is a PROPOSAL deferral (the column's default),
-- and nothing here changes what one means. Nothing WRITES a CHECKPOINT row in
-- this deploy: `RUNS_FLOW_STEPS` refuses a flow with a checkpoint on every
-- engine, so admission never starts a run that could reach one. Deploy 2 flips
-- the Tool Runner's entry, once every container reads the new kind.

-- ─── 1. The columns ─────────────────────────────────────────────────

ALTER TABLE "WorkflowRunDeferral" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'PROPOSAL';
ALTER TABLE "WorkflowRunDeferral" ADD COLUMN "checkpointKey" TEXT;
ALTER TABLE "WorkflowRunDeferral" ALTER COLUMN "proposalId" DROP NOT NULL;

-- ─── 2. The kind's shape ────────────────────────────────────────────
--
-- A PROPOSAL deferral names its proposal and no checkpoint; a CHECKPOINT one
-- names its checkpoint and no proposal. A checkpoint is approved (ACCEPTED, by
-- the person who resumed), aborted (NOT_RESUMED) or left undecided past its
-- window (EXPIRED): never EDITED or REJECTED, which are a proposal's.
ALTER TABLE "WorkflowRunDeferral"
    ADD CONSTRAINT "WorkflowRunDeferral_kind_shape"
    CHECK (
        "kind" IN ('PROPOSAL', 'CHECKPOINT')
        AND (("kind" = 'PROPOSAL') = ("proposalId" IS NOT NULL))
        AND (("kind" = 'CHECKPOINT') = ("checkpointKey" IS NOT NULL))
        AND ("checkpointKey" IS NULL OR "checkpointKey" ~ '^[a-z0-9][a-z0-9_-]{0,63}$')
        AND ("kind" = 'PROPOSAL' OR "decision" IS NULL OR "decision" IN ('ACCEPTED', 'EXPIRED', 'NOT_RESUMED'))
    );

-- ─── 3. The freeze, REPLACED to cover the two new columns ───────────
--
-- Every rule of 20261113210000_workflow_run_deferral is unchanged; `kind` and
-- `checkpointKey` join the columns frozen at insert, so a checkpoint row can
-- never be relabelled a proposal's, or the reverse.
CREATE OR REPLACE FUNCTION workflow_run_deferral_one_way()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'WAITING' OR NEW."transcriptJson" IS NULL THEN
            RAISE EXCEPTION
                'WORKFLOW_RUN_DEFERRAL_STARTS_WAITING: a deferral is written once, WAITING, '
                'with its transcript.';
        END IF;
        RETURN NEW;
    END IF;

    -- The rotation sweeps' re-wrap: only the transcript changes, ciphertext to v2 ciphertext.
    IF NEW."transcriptJson" IS DISTINCT FROM OLD."transcriptJson"
       AND (to_jsonb(NEW) - 'transcriptJson') = (to_jsonb(OLD) - 'transcriptJson')
       AND OLD."transcriptJson" ~ '^v[12]:' AND NEW."transcriptJson" ~ '^v2:'
    THEN
        RETURN NEW;
    END IF;

    IF ROW(NEW."id", NEW."tenantId", NEW."runId", NEW."stepSeq", NEW."toolUseId", NEW."toolCalled",
           NEW."proposalId", NEW."transcriptHash", NEW."model", NEW."elapsedMsAtPark", NEW."parkedAt",
           NEW."kind", NEW."checkpointKey")
       IS DISTINCT FROM
       ROW(OLD."id", OLD."tenantId", OLD."runId", OLD."stepSeq", OLD."toolUseId", OLD."toolCalled",
           OLD."proposalId", OLD."transcriptHash", OLD."model", OLD."elapsedMsAtPark", OLD."parkedAt",
           OLD."kind", OLD."checkpointKey")
    THEN
        RAISE EXCEPTION
            'IMMUTABLE_WORKFLOW_RUN_DEFERRAL: a deferral''s call, kind, proposal or checkpoint, hash, '
            'model and clock never change.';
    END IF;

    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
        (OLD."status" = 'WAITING' AND NEW."status" IN ('DECIDED', 'SETTLED'))
        OR (OLD."status" = 'DECIDED' AND NEW."status" IN ('RESUMED', 'SETTLED'))
    ) THEN
        RAISE EXCEPTION
            'WORKFLOW_RUN_DEFERRAL_ONE_WAY: a deferral moves from % to % only one way; '
            'RESUMED and SETTLED are terminal.',
            OLD."status", NEW."status";
    END IF;

    IF (OLD."decision" IS NOT NULL AND NEW."decision" IS DISTINCT FROM OLD."decision")
       OR (OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt")
       OR (OLD."decidedByUserId" IS NOT NULL AND NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId")
       OR (OLD."resumedAt" IS NOT NULL AND NEW."resumedAt" IS DISTINCT FROM OLD."resumedAt")
       OR (OLD."settledAt" IS NOT NULL AND NEW."settledAt" IS DISTINCT FROM OLD."settledAt")
    THEN
        RAISE EXCEPTION
            'WORKFLOW_RUN_DEFERRAL_WRITE_ONCE: a deferral''s decision and stamps are recorded once '
            'and never revised.';
    END IF;

    IF NEW."transcriptJson" IS DISTINCT FROM OLD."transcriptJson" AND NEW."transcriptJson" IS NOT NULL THEN
        RAISE EXCEPTION
            'WORKFLOW_RUN_DEFERRAL_TRANSCRIPT_FROZEN: a transcript is never rewritten; it is only '
            'cleared, when the run resumes or settles.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
