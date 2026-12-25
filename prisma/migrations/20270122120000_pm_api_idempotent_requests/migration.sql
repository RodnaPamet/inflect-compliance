-- Islestone module A37b: idempotent requests (module map; Islestone's migration
-- 20270122120000_api_idempotent_requests, its sub-phase 5.2b, same licensor; its
-- owner decision 643), in the `pm` schema.
--
-- `ApiIdempotentRequest`: one POST to the module's public API made with an
-- `Idempotency-Key`, kept 24 hours per API key. The same key and body replay the
-- first answer, a different body is 422, one still in flight 409. Neither the
-- header's value nor the request's body is stored: their hex SHA-256s are. The
-- answer's JSON is encrypted (the manifest), written once when the request
-- succeeds; an answer that is not a success deletes the row. The nightly
-- `pm-api-idempotency-purge` deletes rows past their expiry.
--
-- 1) Prisma's DDL.
-- 2) What Prisma cannot declare: the CHECKs; and a trigger that refuses a key of
--    another workspace (the Platform's key has no (id, tenantId) unique for a
--    foreign key to name).
-- 3) Grants: DELETE included, because a row is released or purged.
-- 4) Row-level security with the module-visibility policy.
--
-- The previous release never reads it. Each construct has a catalogue test
-- (tests/integration/pm-api-idempotency.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
-- CreateTable
CREATE TABLE "pm"."ApiIdempotentRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "idempotencyKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "responseBodyEncrypted" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiIdempotentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApiIdempotentRequest_tenantId_expiresAt_idx" ON "pm"."ApiIdempotentRequest"("tenantId", "expiresAt");

-- CreateIndex
CREATE INDEX "ApiIdempotentRequest_apiKeyId_idx" ON "pm"."ApiIdempotentRequest"("apiKeyId");

-- CreateIndex
CREATE UNIQUE INDEX "ApiIdempotentRequest_tenantId_apiKeyId_idempotencyKeyHash_key" ON "pm"."ApiIdempotentRequest"("tenantId", "apiKeyId", "idempotencyKeyHash");

-- AddForeignKey
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "TenantApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────
-- Both hashes are 64 hex characters: nothing the caller sent is stored as it was.
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_hash_shape"
    CHECK ("idempotencyKeyHash" ~ '^[0-9a-f]{64}$' AND "requestHash" ~ '^[0-9a-f]{64}$');

-- An answer is its time, its status and its encrypted body, together or not at
-- all; a stored answer is a success (2xx) and a ciphertext.
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_answer_whole"
    CHECK (("completedAt" IS NULL) = ("httpStatus" IS NULL) AND ("completedAt" IS NULL) = ("responseBodyEncrypted" IS NULL));
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_answer_shape"
    CHECK (("httpStatus" IS NULL OR "httpStatus" BETWEEN 200 AND 299)
        AND ("responseBodyEncrypted" IS NULL OR "responseBodyEncrypted" ~ '^v[12]:'));

-- Kept 24 hours: the expiry after creation and at most a day later.
ALTER TABLE "pm"."ApiIdempotentRequest" ADD CONSTRAINT "ApiIdempotentRequest_expiry_window"
    CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '24 hours');

CREATE OR REPLACE FUNCTION "pm"."api_idempotent_request_own_key"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public."TenantApiKey" k WHERE k."id" = NEW."apiKeyId" AND k."tenantId" = NEW."tenantId") THEN
        RAISE EXCEPTION 'API_IDEMPOTENCY_KEY: an idempotent request names an API key of its own workspace' USING ERRCODE = 'foreign_key_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "api_idempotent_request_own_key"
    BEFORE INSERT OR UPDATE OF "apiKeyId", "tenantId" ON "pm"."ApiIdempotentRequest"
    FOR EACH ROW EXECUTE FUNCTION "pm"."api_idempotent_request_own_key"();

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."ApiIdempotentRequest" TO app_user;
        REVOKE TRUNCATE ON "pm"."ApiIdempotentRequest" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ApiIdempotentRequest']
    LOOP
        EXECUTE format('ALTER TABLE "pm".%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE "pm".%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON "pm".%I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON "pm".%I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON "pm".%I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON "pm".%I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON "pm".%I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON "pm".%I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON "pm".%I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''PM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
