-- Agent 365 Step 6a: a profile version may allow the MESSAGE trigger (a
-- member's message in Teams or Outlook; owner decision 2026-12-13, one trigger
-- for both). The CHECK is widened in the deploy that teaches every reader the
-- value; no writer stores it until the messaging endpoint ships (6b).
--
-- Dropping and re-adding a CHECK on a populated table: every stored row
-- already satisfies the narrower list, so the new constraint validates.
ALTER TABLE "AgentProfileVersion" DROP CONSTRAINT "AgentProfileVersion_triggers_allowed";
ALTER TABLE "AgentProfileVersion" ADD CONSTRAINT "AgentProfileVersion_triggers_allowed"
    CHECK (
        "allowedTriggers" IS NOT NULL
        AND cardinality("allowedTriggers") >= 1
        AND "allowedTriggers" <@ ARRAY['ASK', 'AUTOMATION', 'TEST_RUN', 'MESSAGE']::text[]
    );
