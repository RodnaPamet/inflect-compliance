-- Whether an agent run, or an assistant turn, read data that is a person's own.
--
-- A CRM record can be its owner's alone, and Microsoft Work IQ answers with one
-- member's mail and files. Text a model wrote from such a read is shown only to
-- the person the run or turn acted for. Both columns record that at the time:
--
--   * "WorkflowRun"."readPersonalData" is written false when a run is created
--     and turned true by the read funnel, before the read's result reaches the
--     model. It never goes back (trigger below).
--   * "AiDecisionLog"."readPersonalData" is written at insert for an assistant
--     turn. A run's own rows leave it NULL and are judged by their run.
--
-- NO DEFAULT AND NO BACKFILL. NULL is "not recorded": a row written before this
-- migration, or by a container that predates it. Readers fall back to the run's
-- step ledger, and an assistant row that cannot say is shown only to whoever
-- asked. A default of false would state something nobody observed.
--
-- SAFE FOR A ROLLING DEPLOY: two nullable columns, and a CREATE OR REPLACE of the
-- append-only trigger that adds the new column to the ones no UPDATE may change.
-- An older container never names either column.
ALTER TABLE "WorkflowRun" ADD COLUMN "readPersonalData" BOOLEAN;
ALTER TABLE "AiDecisionLog" ADD COLUMN "readPersonalData" BOOLEAN;

CREATE FUNCTION workflow_run_read_personal_data_one_way() RETURNS trigger AS $$
BEGIN
    IF OLD."readPersonalData" IS TRUE AND NEW."readPersonalData" IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'WorkflowRun.readPersonalData is one-way: a run that read a person''s own data stays marked';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workflow_run_read_personal_data_one_way
    BEFORE UPDATE OF "readPersonalData" ON "WorkflowRun"
    FOR EACH ROW EXECUTE FUNCTION workflow_run_read_personal_data_one_way();

-- The function 20261123120000 installed, with "readPersonalData" in both lists.
CREATE OR REPLACE FUNCTION ai_decision_log_immutable() RETURNS trigger AS $$
BEGIN
    -- The FK's own ON DELETE SET NULL ("aiSystemId") when the AI system is
    -- deleted (#5848): the link goes, the record stays exactly as written.
    IF pg_trigger_depth() > 1
       AND OLD."aiSystemId" IS NOT NULL
       AND NEW."aiSystemId" IS NULL
       AND ROW(NEW."id", NEW."tenantId", NEW."feature", NEW."provider",
               NEW."model", NEW."inputDigest", NEW."outputSummary", NEW."latencyMs",
               NEW."tokensIn", NEW."tokensOut", NEW."guardVerdict", NEW."humanOutcome",
               NEW."sessionRef", NEW."userId", NEW."agentId", NEW."agentProposalId",
               NEW."createdAt", NEW."readPersonalData")
           IS NOT DISTINCT FROM
           ROW(OLD."id", OLD."tenantId", OLD."feature", OLD."provider",
               OLD."model", OLD."inputDigest", OLD."outputSummary", OLD."latencyMs",
               OLD."tokensIn", OLD."tokensOut", OLD."guardVerdict", OLD."humanOutcome",
               OLD."sessionRef", OLD."userId", OLD."agentId", OLD."agentProposalId",
               OLD."createdAt", OLD."readPersonalData")
    THEN
        RETURN NEW;
    END IF;

    -- Every column EXCEPT humanOutcome must be unchanged.
    IF ROW(NEW."id", NEW."tenantId", NEW."feature", NEW."aiSystemId", NEW."provider",
           NEW."model", NEW."inputDigest", NEW."outputSummary", NEW."latencyMs",
           NEW."tokensIn", NEW."tokensOut", NEW."guardVerdict", NEW."sessionRef",
           NEW."userId", NEW."agentId", NEW."agentProposalId", NEW."createdAt",
           NEW."readPersonalData")
       IS DISTINCT FROM
       ROW(OLD."id", OLD."tenantId", OLD."feature", OLD."aiSystemId", OLD."provider",
           OLD."model", OLD."inputDigest", OLD."outputSummary", OLD."latencyMs",
           OLD."tokensIn", OLD."tokensOut", OLD."guardVerdict", OLD."sessionRef",
           OLD."userId", OLD."agentId", OLD."agentProposalId", OLD."createdAt",
           OLD."readPersonalData")
    THEN
        RAISE EXCEPTION 'AiDecisionLog is append-only; only humanOutcome may transition';
    END IF;

    -- humanOutcome is a one-way stamp: it may leave PENDING exactly once.
    IF NEW."humanOutcome" IS DISTINCT FROM OLD."humanOutcome"
       AND OLD."humanOutcome" <> 'PENDING' THEN
        RAISE EXCEPTION 'AiDecisionLog.humanOutcome already recorded (append-only)';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
