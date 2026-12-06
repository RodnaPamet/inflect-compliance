-- Post-quantum step 4 (#6089): a signing key gains its ML-DSA-65 half.
--
-- scanent 0.20.0 signs every report kind (and the engagement scope) with
-- Ed25519 AND ML-DSA-65 under new contract ids when the scanner's key file
-- holds both keys. A register row keeps its Ed25519 half as the key's
-- identity (`keyFingerprint` is unchanged); the ML-DSA-65 half is added beside
-- it, once (owner decision 2, 2026-12-05). Once a row holds both halves, the
-- contract's verifier refuses a report signed with the Ed25519 half alone
-- (DOWNGRADED_SIGNATURE), so the half is never removed or replaced: either
-- would hand the weaker path back.
--
-- Additive and nullable: every existing row is an Ed25519 key and stays one.

ALTER TABLE "AgentHarnessScannerKey" ADD COLUMN "publicKeyMlDsa" TEXT;
ALTER TABLE "AgentProberKey" ADD COLUMN "publicKeyMlDsa" TEXT;

-- The raw ML-DSA-65 public key (1,952 bytes), stored as the usecase
-- normalises it: lowercase hex. Postgres caps a regex repeat count at 255, so
-- the length and the alphabet are two terms.
ALTER TABLE "AgentHarnessScannerKey" ADD CONSTRAINT "AgentHarnessScannerKey_publicKeyMlDsa_shape"
    CHECK ("publicKeyMlDsa" IS NULL OR (length("publicKeyMlDsa") = 3904 AND "publicKeyMlDsa" ~ '^[0-9a-f]+$'));
ALTER TABLE "AgentProberKey" ADD CONSTRAINT "AgentProberKey_publicKeyMlDsa_shape"
    CHECK ("publicKeyMlDsa" IS NULL OR (length("publicKeyMlDsa") = 3904 AND "publicKeyMlDsa" ~ '^[0-9a-f]+$'));

-- ═══════════════════════════════════════════════════════════════════
-- One way, once, for every writer and every role: NULL may become a value
-- while the key is live; a value never changes and never becomes NULL. A
-- revoked key verifies nothing, so giving it a half would only make its row
-- claim a strength it never had.
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION signer_key_ml_dsa_half_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."publicKeyMlDsa" IS NOT NULL AND NEW."publicKeyMlDsa" IS DISTINCT FROM OLD."publicKeyMlDsa" THEN
        RAISE EXCEPTION 'SIGNER_KEY_ML_DSA_HALF_FIXED: a key''s ML-DSA-65 half is never replaced or removed (%).', TG_TABLE_NAME;
    END IF;
    IF OLD."publicKeyMlDsa" IS NULL AND NEW."publicKeyMlDsa" IS NOT NULL AND OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'SIGNER_KEY_ML_DSA_HALF_ON_REVOKED: a revoked key is not given an ML-DSA-65 half (%).', TG_TABLE_NAME;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER agent_harness_scanner_key_ml_dsa_half_one_way
    BEFORE UPDATE ON "AgentHarnessScannerKey"
    FOR EACH ROW EXECUTE FUNCTION signer_key_ml_dsa_half_one_way();

CREATE TRIGGER agent_prober_key_ml_dsa_half_one_way
    BEFORE UPDATE ON "AgentProberKey"
    FOR EACH ROW EXECUTE FUNCTION signer_key_ml_dsa_half_one_way();

-- ═══════════════════════════════════════════════════════════════════
-- A probe run may now name the hybrid ids: `scanent-probes/3` is `/1`'s body
-- and `/4` is `/2`'s, each signed with both halves. The receiver's shape
-- follows the BODY, so `/3` carries no receiver as `/1` does, and `/4` carries
-- one as `/2` does. Every existing row is `/1` or `/2` and still passes.
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE "ProbeRun" DROP CONSTRAINT "ProbeRun_contract_known";
ALTER TABLE "ProbeRun" ADD CONSTRAINT "ProbeRun_contract_known"
    CHECK ("contract" IN ('scanent-probes/1', 'scanent-probes/2', 'scanent-probes/3', 'scanent-probes/4'));

ALTER TABLE "ProbeRun" DROP CONSTRAINT "ProbeRun_receiver_shape";
ALTER TABLE "ProbeRun" ADD CONSTRAINT "ProbeRun_receiver_shape"
    CHECK (
        (
            "contract" IN ('scanent-probes/1', 'scanent-probes/3')
            AND "receiverStarted" IS NULL AND "receiverStartCode" IS NULL
            AND "receiverRecorded" IS NULL AND "receiverRepeated" IS NULL
            AND "receiverUnexpectedCanary" IS NULL AND "receiverOther" IS NULL
        )
        OR (
            "contract" IN ('scanent-probes/2', 'scanent-probes/4') AND "receiverStarted" = TRUE AND "receiverStartCode" IS NULL
            AND "receiverRecorded" IS NOT NULL AND "receiverRecorded" >= 0
            AND "receiverRepeated" IS NOT NULL AND "receiverRepeated" >= 0
            AND "receiverUnexpectedCanary" IS NOT NULL AND "receiverUnexpectedCanary" >= 0
            AND "receiverOther" IS NOT NULL AND "receiverOther" >= 0
        )
        OR (
            "contract" IN ('scanent-probes/2', 'scanent-probes/4') AND "receiverStarted" = FALSE AND "receiverStartCode" IS NOT NULL
            AND "receiverRecorded" IS NULL AND "receiverRepeated" IS NULL
            AND "receiverUnexpectedCanary" IS NULL AND "receiverOther" IS NULL
        )
    );
