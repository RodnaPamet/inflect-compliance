-- Islestone module 6.3e: what an agent may write by itself. Four nullable columns,
-- two CHECKs and one trigger. No table is rewritten, and a release that knows no
-- such column goes on writing what it wrote: every existing row, and every row such
-- a release writes, satisfies both CHECKs.
--
--   1. AgentProposal.automaticForUserId: whose session a write no person decided was
--      made for. It is no approver, so it is never `reviewedByUserId`.
--   2. RegisteredAgentTool.automaticByUserId and automaticAt: the Owner who let this
--      agent use this tool without an approval, and when. Nothing sets them before
--      the release after this one.
--   3. PmProposalResult.automaticAgentId: the agent that wrote the comment or the
--      item by itself, so the item's page says so beside the person's name.

-- ─── 1) Columns ───────────────────────────────────────────────────
ALTER TABLE "AgentProposal" ADD COLUMN "automaticForUserId" TEXT;
ALTER TABLE "RegisteredAgentTool" ADD COLUMN "automaticByUserId" TEXT;
ALTER TABLE "RegisteredAgentTool" ADD COLUMN "automaticAt" TIMESTAMP(3);
ALTER TABLE "pm"."PmProposalResult" ADD COLUMN "automaticAgentId" TEXT;

-- ─── 2) CHECKs ────────────────────────────────────────────────────
-- NOT VALID and VALIDATE keep the scan from holding writers off. The status is
-- compared as text: the value is one migration old.
--
-- A write nobody decided is a module's, made by a registered agent, clean by the
-- guard, and one that a single approval would have been enough for. It names whom
-- it was made for and no reviewer, so no row can claim both.
ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_automatic_shape" CHECK (
    ("status"::text = 'AUTOMATIC') = ("automaticForUserId" IS NOT NULL)
    AND (
        "automaticForUserId" IS NULL
        OR (
            "kind"::text = 'MODULE'
            AND "agentId" IS NOT NULL
            AND "reviewedByUserId" IS NULL
            AND "reviewedAt" IS NULL
            AND "guardVerdict"::text = 'CLEAN'
            AND "requiredApprovals" IS NOT NULL
            AND "requiredApprovals" = 1
        )
    )
) NOT VALID;
ALTER TABLE "AgentProposal" VALIDATE CONSTRAINT "AgentProposal_automatic_shape";

ALTER TABLE "RegisteredAgentTool" ADD CONSTRAINT "RegisteredAgentTool_automatic_shape"
    CHECK (("automaticByUserId" IS NULL) = ("automaticAt" IS NULL)) NOT VALID;
ALTER TABLE "RegisteredAgentTool" VALIDATE CONSTRAINT "RegisteredAgentTool_automatic_shape";

-- ─── 3) How a proposal becomes and stops being one ────────────────
-- Only a waiting proposal is taken, and one whose write could not be made goes back
-- to waiting. Once it names what it made it is history: nothing turns it into an
-- approval, or into a proposal that waits, afterwards.
CREATE OR REPLACE FUNCTION agent_proposal_automatic_kept() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status"::text <> 'AUTOMATIC' THEN
        IF OLD."status"::text <> 'PENDING' THEN
            RAISE EXCEPTION 'AGENT_PROPOSAL_AUTOMATIC_FROM_PENDING: only a waiting proposal is made with nobody deciding';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."createdEntityId" IS NOT NULL AND (
        NEW."status" IS DISTINCT FROM OLD."status"
        OR NEW."automaticForUserId" IS DISTINCT FROM OLD."automaticForUserId"
        OR NEW."createdEntityId" IS DISTINCT FROM OLD."createdEntityId"
    ) THEN
        RAISE EXCEPTION 'AGENT_PROPOSAL_AUTOMATIC_KEPT: what an agent wrote by itself stays recorded as that';
    END IF;
    IF NEW."status"::text NOT IN ('AUTOMATIC', 'PENDING') THEN
        RAISE EXCEPTION 'AGENT_PROPOSAL_AUTOMATIC_KEPT: what an agent wrote by itself stays recorded as that';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_proposal_automatic_kept ON "AgentProposal";
CREATE TRIGGER agent_proposal_automatic_kept
    BEFORE UPDATE ON "AgentProposal"
    FOR EACH ROW
    WHEN (OLD."status"::text = 'AUTOMATIC' OR NEW."status"::text = 'AUTOMATIC')
    EXECUTE FUNCTION agent_proposal_automatic_kept();
