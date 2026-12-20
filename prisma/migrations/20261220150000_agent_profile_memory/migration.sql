-- Agent memory, Step 2: an agent profile version's memory settings, and the
-- workspace's veto (owner decision D-MEM-5, 2026-12-20; docs/agent-memory-design.md).
--
-- The settings live on the version, and only there: a version is approved by a
-- person other than its author and frozen once written, so its approval is the
-- authority. No policy-card ceiling. The workspace's switch, off by default, can
-- only take memory away. Nothing reads either yet: recall and remember are
-- later steps.

-- ─── 1. The version's three settings ────────────────────────────────

ALTER TABLE "AgentProfileVersion"
    ADD COLUMN "memoryMode"          TEXT    NOT NULL DEFAULT 'OFF',
    ADD COLUMN "memoryRetentionDays" INTEGER,
    ADD COLUMN "memoryCategories"    TEXT[]  NOT NULL DEFAULT ARRAY[]::TEXT[];

-- The vocabularies of src/lib/agentic/memory/profile-memory.ts and
-- src/lib/agentic/memory/categories.ts; a unit test reads both sides.
ALTER TABLE "AgentProfileVersion" ADD CONSTRAINT "AgentProfileVersion_memory_shape"
    CHECK (
        "memoryMode" IN ('OFF', 'RECALL', 'RECALL_AND_REMEMBER')
        AND ("memoryRetentionDays" IS NULL OR "memoryRetentionDays" IN (7, 30, 90, 180, 365))
        AND (("memoryMode" = 'RECALL_AND_REMEMBER') = ("memoryRetentionDays" IS NOT NULL))
        AND "memoryCategories" <@ ARRAY['FACT', 'PREFERENCE', 'PROCEDURE', 'OUTCOME']::TEXT[]
        AND (("memoryMode" = 'OFF') = (cardinality("memoryCategories") = 0))
    );

-- ─── 2. The workspace's veto ────────────────────────────────────────

ALTER TABLE "TenantSecuritySettings"
    ADD COLUMN "agentMemoryEnabled" BOOLEAN NOT NULL DEFAULT false;

-- ─── 3. The freeze, REPLACED IN THE SAME MIGRATION ──────────────────
--
-- The lifecycle function freezes the columns it lists, so a column it does not
-- list could be rewritten on an approved version: an approver would have
-- approved one memory setting and the run would get another. It is replaced
-- here with the three memory columns added to the frozen settings. Every rule
-- of 20261113210000_workflow_run_deferral is unchanged.

CREATE OR REPLACE FUNCTION agent_profile_version_lifecycle()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION
                'AGENT_PROFILE_VERSION_STARTS_AT_DRAFT: a version is created as a '
                'DRAFT and reaches review only by being submitted.';
        END IF;
        IF NEW."rejectionReason" IS NOT NULL THEN
            RAISE EXCEPTION
                'AGENT_PROFILE_REJECTION_REASON_WITH_REJECTION: a reason is written '
                'when the version is rejected, not before.';
        END IF;
        RETURN NEW;
    END IF;

    -- The rotation sweeps' re-wrap: only the encrypted columns change, each
    -- from ciphertext to v2 ciphertext.
    IF (NEW."instructions" IS DISTINCT FROM OLD."instructions"
        OR NEW."rejectionReason" IS DISTINCT FROM OLD."rejectionReason"
        OR NEW."flowJson" IS DISTINCT FROM OLD."flowJson"
        OR NEW."subagentsJson" IS DISTINCT FROM OLD."subagentsJson")
       AND (to_jsonb(NEW) - 'instructions' - 'rejectionReason' - 'flowJson' - 'subagentsJson')
           = (to_jsonb(OLD) - 'instructions' - 'rejectionReason' - 'flowJson' - 'subagentsJson')
       AND (NEW."instructions" IS NOT DISTINCT FROM OLD."instructions"
            OR (OLD."instructions" ~ '^v[12]:' AND NEW."instructions" ~ '^v2:'))
       AND (NEW."rejectionReason" IS NOT DISTINCT FROM OLD."rejectionReason"
            OR (OLD."rejectionReason" ~ '^v[12]:' AND NEW."rejectionReason" ~ '^v2:'))
       AND (NEW."flowJson" IS NOT DISTINCT FROM OLD."flowJson"
            OR (OLD."flowJson" ~ '^v[12]:' AND NEW."flowJson" ~ '^v2:'))
       AND (NEW."subagentsJson" IS NOT DISTINCT FROM OLD."subagentsJson"
            OR (OLD."subagentsJson" ~ '^v[12]:' AND NEW."subagentsJson" ~ '^v2:'))
    THEN
        RETURN NEW;
    END IF;

    IF NEW."instructions" IS DISTINCT FROM OLD."instructions" THEN
        RAISE EXCEPTION
            'IMMUTABLE_AGENT_PROFILE_VERSION: a version''s instructions never change; '
            'an edit is a new version, which starts at DRAFT.';
    END IF;

    IF NEW."flowJson" IS DISTINCT FROM OLD."flowJson" THEN
        RAISE EXCEPTION
            'IMMUTABLE_AGENT_PROFILE_VERSION: a version''s flow never changes; '
            'an edit is a new version, which starts at DRAFT.';
    END IF;

    IF NEW."subagentsJson" IS DISTINCT FROM OLD."subagentsJson" THEN
        RAISE EXCEPTION
            'IMMUTABLE_AGENT_PROFILE_VERSION: a version''s sub-agents never change; '
            'an edit is a new version, which starts at DRAFT.';
    END IF;

    IF NEW."rejectionReason" IS DISTINCT FROM OLD."rejectionReason"
       AND NOT (OLD."rejectionReason" IS NULL AND OLD."status" = 'SUBMITTED' AND NEW."status" = 'REJECTED')
    THEN
        RAISE EXCEPTION
            'AGENT_PROFILE_REJECTION_REASON_WITH_REJECTION: a rejection''s reason is '
            'written once, in the move to REJECTED, and never revised.';
    END IF;

    IF OLD."status" = 'SUBMITTED' AND NEW."status" = 'REJECTED'
       AND (NEW."rejectionReason" IS NULL OR char_length(btrim(NEW."rejectionReason")) = 0)
    THEN
        RAISE EXCEPTION
            'AGENT_PROFILE_REJECTION_NEEDS_REASON: a rejected version says why.';
    END IF;

    IF ROW(NEW."id", NEW."tenantId", NEW."profileId", NEW."version", NEW."instructionsHash",
           NEW."toolNames", NEW."skillRefs", NEW."modelTier", NEW."effort", NEW."maxTurns",
           NEW."compactionThresholdTokens", NEW."deferredToolNames",
           NEW."memoryMode", NEW."memoryRetentionDays", NEW."memoryCategories",
           NEW."outputKind", NEW."allowedTriggers", NEW."authoredByUserId", NEW."createdAt")
       IS DISTINCT FROM
       ROW(OLD."id", OLD."tenantId", OLD."profileId", OLD."version", OLD."instructionsHash",
           OLD."toolNames", OLD."skillRefs", OLD."modelTier", OLD."effort", OLD."maxTurns",
           OLD."compactionThresholdTokens", OLD."deferredToolNames",
           OLD."memoryMode", OLD."memoryRetentionDays", OLD."memoryCategories",
           OLD."outputKind", OLD."allowedTriggers", OLD."authoredByUserId", OLD."createdAt")
    THEN
        RAISE EXCEPTION
            'IMMUTABLE_AGENT_PROFILE_VERSION: a version''s settings never change; '
            'an edit is a new version, which starts at DRAFT.';
    END IF;

    IF (OLD."submittedAt" IS NOT NULL AND NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt")
       OR (OLD."submittedByUserId" IS NOT NULL AND NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR (OLD."decidedAt" IS NOT NULL AND NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt")
       OR (OLD."decidedByUserId" IS NOT NULL AND NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId")
       OR (OLD."retiredAt" IS NOT NULL AND NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt")
       OR (OLD."retiredByUserId" IS NOT NULL AND NEW."retiredByUserId" IS DISTINCT FROM OLD."retiredByUserId")
    THEN
        RAISE EXCEPTION
            'AGENT_PROFILE_STAMP_WRITE_ONCE: a review stamp is recorded once and '
            'never revised.';
    END IF;

    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
        (OLD."status" = 'DRAFT' AND NEW."status" IN ('SUBMITTED', 'RETIRED'))
        OR (OLD."status" = 'SUBMITTED' AND NEW."status" IN ('APPROVED', 'REJECTED', 'RETIRED'))
        OR (OLD."status" IN ('APPROVED', 'REJECTED') AND NEW."status" = 'RETIRED')
    ) THEN
        RAISE EXCEPTION
            'AGENT_PROFILE_STATUS_ONE_WAY: a version moves from % to % only one '
            'way; a decided version moves only to RETIRED, and RETIRED is terminal.',
            OLD."status", NEW."status";
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ─── Rolling-deploy safety ──────────────────────────────────────────
--
-- Columns with defaults no older image selects: every version an older image
-- writes reads OFF, which is the behaviour before this step, and every existing
-- version reads OFF. No enum value, so no old client meets a value it cannot
-- read. Nothing reads the settings to act on them until recall and remember.
