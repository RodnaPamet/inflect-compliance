-- Post-quantum step 5 (#6090): hybrid A2A signatures, deploy 1 (READERS).
--
-- A workspace's A2A signing key, a peer's registered key and the key a stored
-- receipt names each gain room for an ML-DSA-65 half beside the Ed25519 one.
-- The Ed25519 half stays the key's identity: every fingerprint is its SPKI
-- hash, exactly as before, so no pin, receipt or key id moves.
--
-- This deploy WRITES no half. Readers learn the hybrid suite now; workspaces
-- sign with it in step 6 (#6091), once every running container can read it
-- (readers before writers). Once a key holds both halves it never accepts an
-- Ed25519-only signature, so a half is added once and never removed or
-- replaced: either would hand the weaker path back.
--
-- Additive and nullable: every existing row is an Ed25519 key and stays one.

ALTER TABLE "TenantA2aSigningKey" ADD COLUMN "publicKeyMlDsa" TEXT;
ALTER TABLE "TenantA2aSigningKey" ADD COLUMN "privateKeySeedMlDsa" TEXT;
ALTER TABLE "PeerAgent" ADD COLUMN "signingPublicKeyMlDsa" TEXT;
ALTER TABLE "PeerAgentMessage" ADD COLUMN "signerPublicKeyMlDsa" TEXT;

-- The raw ML-DSA-65 public key (1,952 bytes), lowercase hex. Postgres caps a
-- regex repeat count at 255, so the length and the alphabet are two terms.
ALTER TABLE "TenantA2aSigningKey" ADD CONSTRAINT "TenantA2aSigningKey_publicKeyMlDsa_shape"
    CHECK ("publicKeyMlDsa" IS NULL OR (length("publicKeyMlDsa") = 3904 AND "publicKeyMlDsa" ~ '^[0-9a-f]+$'));
ALTER TABLE "PeerAgent" ADD CONSTRAINT "PeerAgent_signingPublicKeyMlDsa_shape"
    CHECK ("signingPublicKeyMlDsa" IS NULL OR (length("signingPublicKeyMlDsa") = 3904 AND "signingPublicKeyMlDsa" ~ '^[0-9a-f]+$'));
ALTER TABLE "PeerAgentMessage" ADD CONSTRAINT "PeerAgentMessage_signerPublicKeyMlDsa_shape"
    CHECK ("signerPublicKeyMlDsa" IS NULL OR (length("signerPublicKeyMlDsa") = 3904 AND "signerPublicKeyMlDsa" ~ '^[0-9a-f]+$'));

-- A key in force holds both halves' seeds or neither half; a retired key keeps
-- its public half (receipts signed with it still verify) and holds no seed.
ALTER TABLE "TenantA2aSigningKey" ADD CONSTRAINT "TenantA2aSigningKey_ml_dsa_shape"
    CHECK (
        CASE
            WHEN "retiredAt" IS NULL THEN ("publicKeyMlDsa" IS NULL) = ("privateKeySeedMlDsa" IS NULL)
            ELSE "privateKeySeedMlDsa" IS NULL
        END
    );

-- ═══════════════════════════════════════════════════════════════════
-- TenantA2aSigningKey: the ML-DSA half joins the key's fixed identity.
--
-- Everything the old function held still holds. Added: the half may go from
-- NULL to a value once, on a key in force, together with its seed; it never
-- changes or clears; its seed admits the key-rotation sweeps' re-wrap
-- (ciphertext to v2 ciphertext) exactly as `privateKeySeed` does, and is
-- cleared at retirement. Without the re-wrap rule the tenant DEK sweep would
-- fail on the first key that holds a half.
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION tenant_a2a_signing_key_is_final() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
        OR NEW."publicKey" IS DISTINCT FROM OLD."publicKey"
        OR NEW."fingerprint" IS DISTINCT FROM OLD."fingerprint"
        OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
        OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'An A2A signing key''s identity cannot be changed; rotate to a new key'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."publicKeyMlDsa" IS NOT NULL AND NEW."publicKeyMlDsa" IS DISTINCT FROM OLD."publicKeyMlDsa" THEN
        RAISE EXCEPTION 'A2A_KEY_ML_DSA_HALF_FIXED: an A2A signing key''s ML-DSA-65 half is never replaced or removed'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."publicKeyMlDsa" IS NULL AND NEW."publicKeyMlDsa" IS NOT NULL AND OLD."retiredAt" IS NOT NULL THEN
        RAISE EXCEPTION 'A2A_KEY_ML_DSA_HALF_ON_RETIRED: a retired A2A signing key is not given an ML-DSA-65 half'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."retiredAt" IS NOT NULL AND (
        NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt"
        OR NEW."retiredByUserId" IS DISTINCT FROM OLD."retiredByUserId"
        OR NEW."privateKeySeed" IS NOT NULL
        OR NEW."privateKeySeedMlDsa" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'A retired A2A signing key stays retired'
            USING ERRCODE = 'P0001';
    END IF;
    IF NEW."privateKeySeed" IS NOT NULL
        AND NEW."privateKeySeed" IS DISTINCT FROM OLD."privateKeySeed"
        AND NOT (OLD."privateKeySeed" ~ '^v[12]:' AND NEW."privateKeySeed" ~ '^v2:') THEN
        RAISE EXCEPTION 'An A2A signing key''s seed cannot be replaced; rotate to a new key'
            USING ERRCODE = 'P0001';
    END IF;
    -- The ML-DSA seed is set once with its half (OLD half NULL), then only
    -- re-wrapped or cleared at retirement.
    IF NEW."privateKeySeedMlDsa" IS NOT NULL
        AND NEW."privateKeySeedMlDsa" IS DISTINCT FROM OLD."privateKeySeedMlDsa"
        AND NOT (OLD."publicKeyMlDsa" IS NULL AND OLD."privateKeySeedMlDsa" IS NULL)
        AND NOT (OLD."privateKeySeedMlDsa" ~ '^v[12]:' AND NEW."privateKeySeedMlDsa" ~ '^v2:') THEN
        RAISE EXCEPTION 'An A2A signing key''s ML-DSA-65 seed cannot be replaced; rotate to a new key'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ═══════════════════════════════════════════════════════════════════
-- PeerAgent: the registered ML-DSA half, one way, once.
--
-- Recorded when a person approves the peer's card and its CURRENT key (the
-- same Ed25519 key that was registered) names a half. A changed Ed25519 key is
-- a re-registration, never an amendment, so the half is recorded only beside
-- the key it was published with.
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION peer_agent_ml_dsa_half_one_way() RETURNS trigger AS $$
BEGIN
    IF OLD."signingPublicKeyMlDsa" IS NOT NULL
        AND NEW."signingPublicKeyMlDsa" IS DISTINCT FROM OLD."signingPublicKeyMlDsa" THEN
        RAISE EXCEPTION 'PEER_ML_DSA_HALF_FIXED: a peer''s ML-DSA-65 half is never replaced or removed'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."signingPublicKeyMlDsa" IS NULL AND NEW."signingPublicKeyMlDsa" IS NOT NULL AND (
        NEW."signingPublicKey" IS DISTINCT FROM OLD."signingPublicKey"
        OR NEW."signingKeyFingerprint" IS DISTINCT FROM OLD."signingKeyFingerprint"
        OR OLD."status" = 'RETIRED'
    ) THEN
        RAISE EXCEPTION 'PEER_ML_DSA_HALF_REFUSED: an ML-DSA-65 half is added only beside the registered key of a live peer'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS peer_agent_ml_dsa_half_one_way ON "PeerAgent";
CREATE TRIGGER peer_agent_ml_dsa_half_one_way
    BEFORE UPDATE ON "PeerAgent"
    FOR EACH ROW EXECUTE FUNCTION peer_agent_ml_dsa_half_one_way();

-- `PeerAgentMessage` needs nothing more: `peer_agent_message_is_immutable`
-- compares the whole row (`to_jsonb`), so the new column is write-once already.
