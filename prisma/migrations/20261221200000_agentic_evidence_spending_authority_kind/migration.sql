-- Agent Pay 3.1 — the agentic evidence ledger learns AGENT_SPENDING_AUTHORITY_PER_AGENT.
--
-- One agent's declared spending authority for a month (the envelopes as they
-- stood, their reviews and changes, the findings about them and the kill events
-- that reached the agent) becomes one artefact per target control, through the
-- same `(tenant, control, kind, period, agent)` identity every kind uses. It is a
-- PER-AGENT kind, so both CHECKs move: `…_kind_known` admits the value, and
-- `…_agent_scope` refuses a row of it that names no agent. See
-- `src/lib/agentic/evidence-artefact.ts`.
--
-- FORWARD-ONLY, ADDITIVE. `kind` is TEXT + CHECK so that widening the vocabulary
-- is a CHECK swap and not an `ALTER TYPE` (20260906150000 gives the rolling-deploy
-- reason), which is why this is ONE deploy and not the two an enum value needs.
-- Both constraints keep their NAMES. The statements run in one migration script,
-- one implicit transaction, so there is no instant at which the column carries no
-- CHECK. Re-adding them re-validates the stored rows: every stored kind is one of
-- the seven older values, and the new value appears in neither, so each new
-- predicate gives every stored row the answer the old one gave.
--
-- ROLLING-DEPLOY SAFETY. A container built before this migration never writes the
-- new value; its withdrawal sweep skips a kind its build does not know
-- (`withdrawalReasonFor`), so it neither fails on the new rows nor withdraws them;
-- and its retirement cascade withdraws by `agentId`, whatever the kind, so an
-- agent retired on an old container still loses its open-period row of this kind.
-- The trigger `agentic_evidence_artefact_refuses_retired_agent` (20261018140000)
-- also keys on `agentId`, so it covers the new kind with no change. A container
-- built after this migration that runs before it is applied hits a check violation
-- on its first write; the job counts that tenant as skipped and the next daily
-- tick retries.
--
-- ROLLBACK. Redeploy the prior image; the migration stays. Narrowing either CHECK
-- again would fail as soon as one artefact of this kind exists, and the artefacts
-- are evidence that is withdrawn, never deleted, so this is forward-fix only.

ALTER TABLE "AgenticEvidenceArtefact" DROP CONSTRAINT IF EXISTS "AgenticEvidenceArtefact_kind_known";
ALTER TABLE "AgenticEvidenceArtefact"
    ADD CONSTRAINT "AgenticEvidenceArtefact_kind_known"
    CHECK ("kind" IN (
        'AGENT_ACTION_RECEIPTS',
        'AI_DECISION_RECORDS',
        'AGENT_HARNESS_SCANS',
        'INTEGRATION_PASSPORTS',
        'AGENT_ACTION_RECEIPTS_PER_AGENT',
        'AI_DECISION_RECORDS_PER_AGENT',
        'PROBE_RUNS',
        'AGENT_SPENDING_AUTHORITY_PER_AGENT'
    ));

ALTER TABLE "AgenticEvidenceArtefact" DROP CONSTRAINT IF EXISTS "AgenticEvidenceArtefact_agent_scope";
ALTER TABLE "AgenticEvidenceArtefact"
    ADD CONSTRAINT "AgenticEvidenceArtefact_agent_scope"
    CHECK (("agentId" IS NOT NULL) = ("kind" IN (
        'AGENT_ACTION_RECEIPTS_PER_AGENT',
        'AI_DECISION_RECORDS_PER_AGENT',
        'AGENT_SPENDING_AUTHORITY_PER_AGENT'
    )));
