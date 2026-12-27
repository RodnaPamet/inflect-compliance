-- Islestone module 6.4c: who asked the assistant for a proposal. One nullable
-- column, one CHECK and one trigger. No table is rewritten, and a release that
-- knows no such column goes on writing what it wrote: every existing row, and
-- every row such a release writes, names nobody and is decided in the review
-- queue alone, as it is today.
--
-- Back out with the release that reads it: drop the trigger, its function, the
-- constraint and the column. Nothing else names them.

-- ─── 1) Column ────────────────────────────────────────────────────
ALTER TABLE "AgentProposal" ADD COLUMN "askedByUserId" TEXT;

-- ─── 2) CHECK ─────────────────────────────────────────────────────
-- A person asked in their own session: no agent, no key and no run made the row.
-- NOT VALID and VALIDATE keep the scan from holding writers off.
ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_asked_shape" CHECK (
    "askedByUserId" IS NULL
    OR ("agentId" IS NULL AND "proposedViaKeyId" IS NULL AND "runId" IS NULL)
) NOT VALID;
ALTER TABLE "AgentProposal" VALIDATE CONSTRAINT "AgentProposal_asked_shape";

-- ─── 3) Written with the row, or never ────────────────────────────
-- Being the one who asked may let a person decide, so nobody becomes it later:
-- not on a row that names somebody else, and not on one that names nobody.
CREATE OR REPLACE FUNCTION agent_proposal_asker_kept() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'AGENT_PROPOSAL_ASKER_KEPT: who asked for a proposal is written with it and never changed';
END;
$$;

DROP TRIGGER IF EXISTS agent_proposal_asker_kept ON "AgentProposal";
CREATE TRIGGER agent_proposal_asker_kept
    BEFORE UPDATE OF "askedByUserId" ON "AgentProposal"
    FOR EACH ROW
    WHEN (NEW."askedByUserId" IS DISTINCT FROM OLD."askedByUserId")
    EXECUTE FUNCTION agent_proposal_asker_kept();
