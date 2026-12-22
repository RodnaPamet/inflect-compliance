-- A key rotation re-seals every encrypted value, and
-- `AccessReviewConnectedDecision.notes` is one: the field-encryption layer
-- seals it because it shares a name with a manifest field. The rotation sweeps
-- did not walk it, so the refusal below never met them. They do now, and a
-- decision that is recorded refused the new ciphertext, which kept a rotation
-- from ever finishing.
--
-- The function is the one from 20261018130100 with one admitted write added: on
-- a recorded decision, `notes` may go from a value beginning `v1:` or `v2:` to
-- a sealed one while every other column stays as it was. Nothing else about a
-- recorded decision can change, and a decision that is not recorded is
-- unaffected.
CREATE OR REPLACE FUNCTION access_review_connected_decision_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."notes" IS DISTINCT FROM OLD."notes"
        AND OLD."notes" ~ '^v[12]:'
        AND NEW."notes" ~ '^v[12]:[A-Za-z0-9+/]{38,}={0,2}$'
        AND (to_jsonb(NEW) - 'notes') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'notes')
    THEN
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
        OR NEW."accessReviewId" IS DISTINCT FROM OLD."accessReviewId"
        OR NEW."subjectRef" IS DISTINCT FROM OLD."subjectRef"
        OR NEW."snapshotJson"::jsonb IS DISTINCT FROM OLD."snapshotJson"::jsonb
        OR NEW."subjectAgentId" IS DISTINCT FROM OLD."subjectAgentId"
        OR NEW."subjectOwnerUserId" IS DISTINCT FROM OLD."subjectOwnerUserId"
        OR (NEW."connectedAccountId" IS DISTINCT FROM OLD."connectedAccountId" AND NEW."connectedAccountId" IS NOT NULL)
    THEN
        RAISE EXCEPTION 'ACCESS_REVIEW_SUBJECT_FROZEN: a campaign subject is frozen when the campaign is created'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."decision" IS NOT NULL AND (
        NEW."decision" IS DISTINCT FROM OLD."decision"
        OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt"
        OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"
        OR NEW."notes" IS DISTINCT FROM OLD."notes"
    ) THEN
        RAISE EXCEPTION 'ACCESS_REVIEW_DECISION_STAMPED: a recorded decision cannot be changed'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."executedAt" IS NOT NULL AND (
        NEW."executedAt" IS DISTINCT FROM OLD."executedAt"
        OR NEW."executedByUserId" IS DISTINCT FROM OLD."executedByUserId"
    ) THEN
        RAISE EXCEPTION 'ACCESS_REVIEW_DECISION_STAMPED: an executed decision cannot be changed'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;
