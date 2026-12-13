-- Microsoft Agent 365, Step 2 part 2 (#6337): retiring an agent disables its
-- Entra agent identity (owner decision, 2026-12-12). A fourth state, DISABLED,
-- and the time the disable was confirmed by Graph.
--
-- Additive in effect: one nullable column, and two CHECKs widened to admit the
-- new state. Every row a previous build wrote still satisfies them, and a
-- previous build never writes DISABLED.

ALTER TABLE "AgentEntraIdentity" ADD COLUMN "disabledAt" TIMESTAMP(3);

ALTER TABLE "AgentEntraIdentity" DROP CONSTRAINT "AgentEntraIdentity_state_known";
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_state_known"
    CHECK ("state" IN ('PENDING', 'ACTIVE', 'DISABLED', 'DELETED'));

ALTER TABLE "AgentEntraIdentity" DROP CONSTRAINT "AgentEntraIdentity_state_shape";
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_state_shape"
    CHECK (("state" = 'PENDING' AND "entraObjectId" IS NULL AND "entraAppId" IS NULL AND "registeredAt" IS NULL)
        OR ("state" IN ('ACTIVE', 'DISABLED', 'DELETED') AND "entraObjectId" IS NOT NULL AND "entraAppId" IS NOT NULL AND "registeredAt" IS NOT NULL));

-- A DISABLED row says when; no other state carries the time.
ALTER TABLE "AgentEntraIdentity" ADD CONSTRAINT "AgentEntraIdentity_disabled_shape"
    CHECK (("state" = 'DISABLED') = ("disabledAt" IS NOT NULL));
