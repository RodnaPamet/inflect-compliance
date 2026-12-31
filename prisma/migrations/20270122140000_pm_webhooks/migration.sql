-- Islestone module A37c: webhooks and their delivery log (module map; Islestone's
-- migration 20270123120100_webhooks, its sub-phase 5.2c, same licensor; its owner
-- decisions 653 to 658), in the `pm` schema.
--
-- 1) `Webhook`: a URL that receives signed deliveries of chosen events, the
--    workspace's (`projectId` NULL) or one project's, going with the project. The
--    URL and the signing secrets are ciphertext (the manifest, and a CHECK); the
--    host is plaintext for display. Deleted softly: `app_user` holds no DELETE.
-- 2) `WebhookDelivery`: one event sent to one webhook. `idempotencyKey` is the
--    `webhook-id` header, unique per webhook among first sends; the payload is
--    ciphertext. `app_user` holds DELETE for the 30-day purge.
-- 3) `WebhookDeliveryAttempt`: one attempt's time, status and failure code, never
--    a response's body or header. It goes with its delivery.
--
-- The previous release never reads them. Each construct has a catalogue test
-- (tests/integration/pm-webhooks.test.ts).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────
CREATE TYPE "pm"."WebhookStatus" AS ENUM ('ENABLED', 'DISABLED');
CREATE TYPE "pm"."WebhookHold" AS ENUM ('REPEATED_FAILURES', 'PROJECT_ARCHIVED', 'URL_REFUSED');
CREATE TYPE "pm"."WebhookDeliveryCause" AS ENUM ('EVENT', 'AUTOMATION', 'TEST', 'SENT_AGAIN');
CREATE TYPE "pm"."WebhookDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED');
CREATE TYPE "pm"."WebhookDeliveryFailure" AS ENUM ('URL_REFUSED', 'REDIRECT_REFUSED', 'TIMED_OUT', 'CONNECTION_FAILED', 'HTTP_STATUS', 'ATTEMPTS_EXHAUSTED', 'WEBHOOK_OFF', 'WEBHOOK_HELD', 'WEBHOOK_DELETED');

CREATE TABLE "pm"."Webhook" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "urlEncrypted" TEXT NOT NULL,
    "urlHost" TEXT NOT NULL,
    "signingSecretEncrypted" TEXT NOT NULL,
    "previousSigningSecretEncrypted" TEXT,
    "previousSigningSecretEndsAt" TIMESTAMP(3),
    "eventNames" TEXT[],
    "status" "pm"."WebhookStatus" NOT NULL DEFAULT 'ENABLED',
    "heldAt" TIMESTAMP(3),
    "holdReason" "pm"."WebhookHold",
    "heldEventCount" INTEGER NOT NULL DEFAULT 0,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "failingSince" TIMESTAMP(3),
    "lastSucceededAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Webhook_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."WebhookDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "cause" "pm"."WebhookDeliveryCause" NOT NULL,
    "eventName" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "executionId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "status" "pm"."WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "failureCode" "pm"."WebhookDeliveryFailure",
    "httpStatus" INTEGER,
    "sentAgainFromId" TEXT,
    "sentAgainByUserId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."WebhookDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "httpStatus" INTEGER,
    "elapsedMs" INTEGER,
    "failureCode" "pm"."WebhookDeliveryFailure",

    CONSTRAINT "WebhookDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Webhook_tenantId_deletedAt_status_idx" ON "pm"."Webhook"("tenantId", "deletedAt", "status");
CREATE INDEX "Webhook_tenantId_projectId_idx" ON "pm"."Webhook"("tenantId", "projectId");
CREATE UNIQUE INDEX "Webhook_id_tenantId_key" ON "pm"."Webhook"("id", "tenantId");
CREATE INDEX "WebhookDelivery_tenantId_webhookId_createdAt_id_idx" ON "pm"."WebhookDelivery"("tenantId", "webhookId", "createdAt" DESC, "id");
CREATE INDEX "WebhookDelivery_tenantId_webhookId_status_createdAt_idx" ON "pm"."WebhookDelivery"("tenantId", "webhookId", "status", "createdAt");
CREATE INDEX "WebhookDelivery_tenantId_createdAt_idx" ON "pm"."WebhookDelivery"("tenantId", "createdAt");
CREATE UNIQUE INDEX "WebhookDelivery_id_tenantId_key" ON "pm"."WebhookDelivery"("id", "tenantId");
CREATE INDEX "WebhookDeliveryAttempt_tenantId_deliveryId_idx" ON "pm"."WebhookDeliveryAttempt"("tenantId", "deliveryId");
CREATE UNIQUE INDEX "WebhookDeliveryAttempt_deliveryId_attemptNumber_key" ON "pm"."WebhookDeliveryAttempt"("deliveryId", "attemptNumber");

ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_tenantId_fkey" FOREIGN KEY ("webhookId", "tenantId") REFERENCES "pm"."Webhook"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."WebhookDeliveryAttempt" ADD CONSTRAINT "WebhookDeliveryAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pm"."WebhookDeliveryAttempt" ADD CONSTRAINT "WebhookDeliveryAttempt_deliveryId_tenantId_fkey" FOREIGN KEY ("deliveryId", "tenantId") REFERENCES "pm"."WebhookDelivery"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) What Prisma cannot declare ────────────────────────────────

-- A webhook: a name of 1 to 100 characters, a host, its encrypted URL and
-- secrets (ciphertext only), the previous secret's two columns and the hold's
-- both or neither, at least one event and at most 64, and its counters.
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_name_length" CHECK (char_length("name") BETWEEN 1 AND 100);
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_host_length" CHECK (char_length("urlHost") BETWEEN 1 AND 253);
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_secrets_ciphertext"
    CHECK ("urlEncrypted" ~ '^v[12]:' AND "signingSecretEncrypted" ~ '^v[12]:'
        AND ("previousSigningSecretEncrypted" IS NULL OR "previousSigningSecretEncrypted" ~ '^v[12]:'));
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_previous_secret_both_or_neither"
    CHECK (("previousSigningSecretEncrypted" IS NULL) = ("previousSigningSecretEndsAt" IS NULL));
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_hold_both_or_neither" CHECK (("heldAt" IS NULL) = ("holdReason" IS NULL));
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_events_present"
    CHECK ("eventNames" IS NOT NULL AND cardinality("eventNames") BETWEEN 1 AND 64);
ALTER TABLE "pm"."Webhook" ADD CONSTRAINT "Webhook_counters_nonnegative"
    CHECK ("heldEventCount" >= 0 AND "consecutiveFailures" >= 0 AND "version" >= 1);

-- A delivery: its id the shape `computeDeliveryId` writes, its payload
-- ciphertext only, its attempts 0 to 8, a lease only while SENDING, a failure
-- code only once FAILED or CANCELLED, "Send again"'s two columns only on a
-- delivery that is one, a status code a status code.
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_key_shape" CHECK ("idempotencyKey" ~ '^whd_[0-9a-f]{32}$');
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_event_shape" CHECK ("eventName" ~ '^[A-Z][A-Z_]{1,63}$');
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_payload_ciphertext" CHECK ("payloadJson" ~ '^v[12]:');
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_attempts_range" CHECK ("attemptCount" BETWEEN 0 AND 8);
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_lease_while_sending" CHECK (("status" = 'SENDING') = ("leaseUntil" IS NOT NULL));
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_failure_when_ended"
    CHECK ("failureCode" IS NULL OR "status" IN ('FAILED', 'CANCELLED'));
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_sent_again_whole"
    CHECK (("cause" = 'SENT_AGAIN') = ("sentAgainFromId" IS NOT NULL) AND ("sentAgainFromId" IS NULL) = ("sentAgainByUserId" IS NULL));
ALTER TABLE "pm"."WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_http_status_range" CHECK ("httpStatus" IS NULL OR "httpStatus" BETWEEN 100 AND 599);

ALTER TABLE "pm"."WebhookDeliveryAttempt" ADD CONSTRAINT "WebhookDeliveryAttempt_number_range" CHECK ("attemptNumber" BETWEEN 1 AND 8);
ALTER TABLE "pm"."WebhookDeliveryAttempt" ADD CONSTRAINT "WebhookDeliveryAttempt_http_status_range" CHECK ("httpStatus" IS NULL OR "httpStatus" BETWEEN 100 AND 599);
ALTER TABLE "pm"."WebhookDeliveryAttempt" ADD CONSTRAINT "WebhookDeliveryAttempt_elapsed_nonnegative" CHECK ("elapsedMs" IS NULL OR "elapsedMs" >= 0);

-- One first send per webhook and event. "Send again"
-- repeats the id on a row of its own, so the unique leaves it out; the
-- dispatch's `createMany({ skipDuplicates: true })` on this index makes a
-- re-dispatched event queue nothing twice.
CREATE UNIQUE INDEX "WebhookDelivery_first_send_once" ON "pm"."WebhookDelivery"("webhookId", "idempotencyKey")
    WHERE "cause" <> 'SENT_AGAIN';

-- The sweep's two reads, each tenant-leading.
CREATE INDEX "WebhookDelivery_due" ON "pm"."WebhookDelivery"("tenantId", "nextAttemptAt") WHERE "status" = 'PENDING';
CREATE INDEX "WebhookDelivery_sending" ON "pm"."WebhookDelivery"("tenantId", "leaseUntil") WHERE "status" = 'SENDING';

-- ─── 3) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."Webhook" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."Webhook" FROM app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."WebhookDelivery" TO app_user;
        REVOKE TRUNCATE ON "pm"."WebhookDelivery" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "pm"."WebhookDeliveryAttempt" TO app_user;
        REVOKE DELETE, TRUNCATE ON "pm"."WebhookDeliveryAttempt" FROM app_user;
    END IF;
END
$$;

-- ─── 4) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['Webhook', 'WebhookDelivery', 'WebhookDeliveryAttempt']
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
