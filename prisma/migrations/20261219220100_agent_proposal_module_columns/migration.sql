-- A module's proposal names its module and action (Inflect Business P11.3c3;
-- decision U25), deploy 1 of 2.
--
-- `sourceModule` is the module whose record approval creates, `moduleAction`
-- that module's action (`task`), registered in
-- `src/lib/modules/agent-proposals.ts`. Both are set exactly when the kind is
-- MODULE, at creation, and never changed. Every existing row is NULL in both,
-- so this migration changes what no reader sees.
--
-- No row policy: a proposal is the Platform engine's row, read by paths that
-- must keep working whatever the reader holds (the expiry sweep, the
-- retirement cascade that expires an agent's open proposals, the breaker's
-- counts). The review surfaces, which are what show a proposal's content to a
-- person, hide a module's proposal from anybody who cannot read the module
-- (`modulesReadableBy`), and every review act refuses it.

-- AlterTable
ALTER TABLE "AgentProposal" ADD COLUMN "sourceModule" "GrantedModule",
ADD COLUMN "moduleAction" TEXT;

-- A MODULE proposal names both, is a CREATE and names no target; any other
-- kind names neither. The kind is compared as text: the enum value was added
-- by the previous migration.
ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_module_shape" CHECK (
    (
        "kind"::text = 'MODULE'
        AND "sourceModule" IS NOT NULL
        AND "moduleAction" IS NOT NULL
        AND "operation"::text = 'CREATE'
        AND "targetEntityId" IS NULL
    )
    OR (
        "kind"::text <> 'MODULE'
        AND "sourceModule" IS NULL
        AND "moduleAction" IS NULL
    )
);

ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_module_action_format" CHECK (
    "moduleAction" IS NULL OR "moduleAction" ~ '^[a-z][a-z_]{0,39}$'
);

-- Set when the proposal is created, never changed: a proposal moved to another
-- module, or another action, would be approved as something nobody reviewed.
CREATE OR REPLACE FUNCTION agent_proposal_module_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."sourceModule" IS DISTINCT FROM OLD."sourceModule"
        OR NEW."moduleAction" IS DISTINCT FROM OLD."moduleAction" THEN
        RAISE EXCEPTION 'AGENT_PROPOSAL_MODULE_FROZEN: a proposal''s module and action are set when it is created and never changed';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_proposal_module_frozen ON "AgentProposal";
CREATE TRIGGER agent_proposal_module_frozen
    BEFORE UPDATE OF "sourceModule", "moduleAction" ON "AgentProposal"
    FOR EACH ROW EXECUTE FUNCTION agent_proposal_module_frozen();
