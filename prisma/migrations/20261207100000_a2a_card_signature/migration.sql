-- Post-quantum step 6 (#6091): hybrid A2A signatures, deploy 2 (WRITERS).
--
-- From this deploy a workspace's A2A key gains its ML-DSA-65 half on first
-- use and signs its card with both halves. Node's ML-DSA-65 is hedged, so the
-- same card signed twice would differ; a peer pins the WHOLE card, signatures
-- included, and re-reads it within 15 minutes. The ML-DSA signatures a card
-- carries are therefore stored here the first time and reused, so the card is
-- the same bytes on every fetch and every replica (owner decision 2026-12-07).
--
-- A new table, nothing else: step 5 (#6090) already added the key's half and
-- its triggers. Not secret (a card is public), so nothing is encrypted.

CREATE TABLE "TenantA2aCardSignature" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "messageDigest" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantA2aCardSignature_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TenantA2aCardSignature_tenantId_keyId_messageDigest_key"
    ON "TenantA2aCardSignature"("tenantId", "keyId", "messageDigest");
CREATE INDEX "TenantA2aCardSignature_tenantId_keyId_idx" ON "TenantA2aCardSignature"("tenantId", "keyId");

ALTER TABLE "TenantA2aCardSignature" ADD CONSTRAINT "TenantA2aCardSignature_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TenantA2aCardSignature" ADD CONSTRAINT "TenantA2aCardSignature_keyId_tenantId_fkey"
    FOREIGN KEY ("keyId", "tenantId") REFERENCES "TenantA2aSigningKey"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A SHA-256 digest, and an ML-DSA-65 signature (3,309 bytes), both lowercase
-- hex. Postgres caps a regex repeat count at 255, so the length and the
-- alphabet are two terms.
ALTER TABLE "TenantA2aCardSignature" ADD CONSTRAINT "TenantA2aCardSignature_shape"
    CHECK (
        "messageDigest" ~ '^[0-9a-f]{64}$'
        AND length("signature") = 6618 AND "signature" ~ '^[0-9a-f]+$'
    );

-- Write-once. A changed stored signature would change the card under every
-- peer's pin; the app holds no UPDATE, and this is the backstop.
CREATE OR REPLACE FUNCTION tenant_a2a_card_signature_is_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'A stored A2A card signature is write-once and cannot be changed'
        USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS tenant_a2a_card_signature_is_immutable ON "TenantA2aCardSignature";
CREATE TRIGGER tenant_a2a_card_signature_is_immutable
    BEFORE UPDATE ON "TenantA2aCardSignature"
    FOR EACH ROW EXECUTE FUNCTION tenant_a2a_card_signature_is_immutable();

-- Default privileges grant every verb to app_user (20260323180000), so the
-- verbs this table must not allow are revoked explicitly: SELECT, INSERT only.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "TenantA2aCardSignature" TO app_user;
        REVOKE UPDATE, DELETE ON "TenantA2aCardSignature" FROM app_user;
    END IF;
END
$$;

ALTER TABLE "TenantA2aCardSignature" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantA2aCardSignature" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "TenantA2aCardSignature";
CREATE POLICY tenant_isolation ON "TenantA2aCardSignature"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "TenantA2aCardSignature";
CREATE POLICY tenant_isolation_insert ON "TenantA2aCardSignature"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "TenantA2aCardSignature";
CREATE POLICY superuser_bypass ON "TenantA2aCardSignature"
    USING (current_setting('role') != 'app_user');
