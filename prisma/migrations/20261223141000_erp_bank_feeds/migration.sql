-- Inflect Business P20.1b: read-only bank feeds, their consent and checkpoints.

-- CreateTable
CREATE TABLE "ErpBankFeedConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "feedProvider" TEXT NOT NULL,
    "feedGrantToken" TEXT,
    "consentScope" TEXT NOT NULL,
    "consentReference" TEXT NOT NULL,
    "consentedByUserId" TEXT NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consentExpiresOn" DATE NOT NULL,
    "syncCursor" TEXT,
    "syncEpoch" INTEGER NOT NULL DEFAULT 1,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncOutcome" TEXT,
    "lastSuccessAt" TIMESTAMP(3),
    "gapCheckpointId" TEXT,
    "pausedAt" TIMESTAMP(3),
    "pausedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "revocationCode" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankFeedConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankFeedCheckpoint" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "cursorAfter" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "throughDay" DATE NOT NULL,
    "closingMinor" INTEGER NOT NULL,
    "verified" BOOLEAN NOT NULL,
    "gapMinor" INTEGER,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "rolledBackAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankFeedCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpBankFeedConnection_tenantId_bookId_createdAt_idx" ON "ErpBankFeedConnection"("tenantId", "bookId", "createdAt");

-- CreateIndex
CREATE INDEX "ErpBankFeedConnection_bankAccountId_idx" ON "ErpBankFeedConnection"("bankAccountId");

-- CreateIndex
CREATE INDEX "ErpBankFeedCheckpoint_tenantId_connectionId_idx" ON "ErpBankFeedCheckpoint"("tenantId", "connectionId");

-- CreateIndex
CREATE INDEX "ErpBankFeedCheckpoint_statementId_idx" ON "ErpBankFeedCheckpoint"("statementId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankFeedCheckpoint_connectionId_sequence_key" ON "ErpBankFeedCheckpoint"("connectionId", "sequence");

-- AddForeignKey
ALTER TABLE "ErpBankFeedConnection" ADD CONSTRAINT "ErpBankFeedConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankFeedConnection" ADD CONSTRAINT "ErpBankFeedConnection_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "ErpBankAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankFeedCheckpoint" ADD CONSTRAINT "ErpBankFeedCheckpoint_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankFeedCheckpoint" ADD CONSTRAINT "ErpBankFeedCheckpoint_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ErpBankFeedConnection"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankFeedCheckpoint" ADD CONSTRAINT "ErpBankFeedCheckpoint_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "ErpBankStatement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- One live feed per bank account.
CREATE UNIQUE INDEX "ErpBankFeedConnection_live_account_key" ON "ErpBankFeedConnection"("tenantId", "bankAccountId") WHERE "revokedAt" IS NULL;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- A consent to read lasts at most 180 days; a revoked one holds no token.
ALTER TABLE "ErpBankFeedConnection" ADD CONSTRAINT "ErpBankFeedConnection_shape"
    CHECK ("feedProvider" = 'SYNTHETIC'
       AND "consentScope" = 'TRANSACTIONS_READ'
       AND char_length("consentReference") BETWEEN 1 AND 120
       AND "consentExpiresOn" <= ("consentedAt"::date + 180)
       AND ("syncCursor" IS NULL OR char_length("syncCursor") BETWEEN 1 AND 500)
       AND "syncEpoch" >= 1
       AND ("lastSyncOutcome" IS NULL OR "lastSyncOutcome" IN ('CAUGHT_UP', 'MORE_TO_READ', 'GAP', 'FAILED', 'UNREADABLE', 'ACCOUNT_MISMATCH', 'CONSENT_EXPIRED', 'REVOKED'))
       AND (("lastSyncOutcome" IS NULL) = ("lastSyncAt" IS NULL))
       AND (("pausedAt" IS NULL) = ("pausedByUserId" IS NULL))
       AND (("revokedAt" IS NULL AND "revocationCode" IS NULL AND "revokedByUserId" IS NULL AND "feedGrantToken" IS NOT NULL)
         OR ("revokedAt" IS NOT NULL AND "feedGrantToken" IS NULL AND "revocationCode" IS NOT NULL AND "revocationCode" IN ('BY_PERSON', 'BY_PROVIDER')))
       AND "version" >= 1);

ALTER TABLE "ErpBankFeedCheckpoint" ADD CONSTRAINT "ErpBankFeedCheckpoint_shape"
    CHECK ("sequence" >= 1
       AND char_length("cursorAfter") BETWEEN 1 AND 500
       AND ("verified" = ("gapMinor" IS NULL))
       AND (("acceptedAt" IS NULL) = ("acceptedByUserId" IS NULL))
       AND ("acceptedAt" IS NULL OR NOT "verified"));

-- ─── A feed: its consent never changes; revoking is final ──────────────────
CREATE OR REPLACE FUNCTION erp_bank_feed_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    frozen text[] := ARRAY['id', 'tenantId', 'bookId', 'bankAccountId', 'feedProvider', 'consentScope', 'consentReference',
                           'consentedByUserId', 'consentedAt', 'consentExpiresOn', 'createdAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."revokedAt" IS NOT NULL OR NEW."syncCursor" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_BANK_FEED_FIXED: a feed begins live, with nothing read';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM "ErpBankAccount" a
             WHERE a."id" = NEW."bankAccountId" AND a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId" AND a."accountStatus" = 'ACTIVE') THEN
            RAISE EXCEPTION 'ERP_BANK_FEED_FIXED: a feed reads one active bank account of the book';
        END IF;
        RETURN NEW;
    END IF;
    -- A key-rotation sweep re-wrapping the token's ciphertext.
    IF (to_jsonb(NEW) - 'feedGrantToken') = (to_jsonb(OLD) - 'feedGrantToken')
       AND OLD."feedGrantToken" ~ '^v[12]:' AND (NEW."feedGrantToken" ~ '^v2:' OR (OLD."feedGrantToken" ~ '^v1:' AND NEW."feedGrantToken" ~ '^v1:')) THEN
        RETURN NEW;
    END IF;
    IF OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_BANK_FEED_FIXED: a revoked feed never changes';
    END IF;
    IF (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(NEW)) AS e(k, v) WHERE k = ANY (frozen))
       IS DISTINCT FROM (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(OLD)) AS e(k, v) WHERE k = ANY (frozen))
       OR (NEW."feedGrantToken" IS DISTINCT FROM OLD."feedGrantToken" AND NEW."feedGrantToken" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_BANK_FEED_FIXED: a consent never changes; a new one is a new feed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_feed_connection_guard ON "ErpBankFeedConnection";
CREATE TRIGGER erp_bank_feed_connection_guard BEFORE INSERT OR UPDATE ON "ErpBankFeedConnection"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_feed_connection_guard();

-- ─── A checkpoint: written with its page; accepted or rolled back once ─────
CREATE OR REPLACE FUNCTION erp_bank_feed_checkpoint_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."acceptedAt" IS NOT NULL OR NEW."rolledBackAt" IS NOT NULL OR NOT EXISTS (
            SELECT 1 FROM "ErpBankFeedConnection" c JOIN "ErpBankStatement" s ON s."id" = NEW."statementId"
             WHERE c."id" = NEW."connectionId" AND c."tenantId" = NEW."tenantId" AND c."revokedAt" IS NULL
               AND s."tenantId" = NEW."tenantId" AND s."bankAccountId" = c."bankAccountId" AND s."closingMinor" = NEW."closingMinor") THEN
            RAISE EXCEPTION 'ERP_BANK_CHECKPOINT_FIXED: a checkpoint is one page of a live feed';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'acceptedAt' - 'acceptedByUserId' - 'rolledBackAt') IS DISTINCT FROM (to_jsonb(OLD) - 'acceptedAt' - 'acceptedByUserId' - 'rolledBackAt')
       OR (OLD."acceptedAt" IS NOT NULL AND NEW."acceptedAt" IS DISTINCT FROM OLD."acceptedAt")
       OR OLD."rolledBackAt" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_BANK_CHECKPOINT_FIXED: a checkpoint is accepted or rolled back, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_feed_checkpoint_guard ON "ErpBankFeedCheckpoint";
CREATE TRIGGER erp_bank_feed_checkpoint_guard BEFORE INSERT OR UPDATE ON "ErpBankFeedCheckpoint"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_feed_checkpoint_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBankFeedConnection", "ErpBankFeedCheckpoint" TO app_user;
        REVOKE DELETE ON "ErpBankFeedConnection", "ErpBankFeedCheckpoint" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBankFeedConnection', 'ErpBankFeedCheckpoint']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
