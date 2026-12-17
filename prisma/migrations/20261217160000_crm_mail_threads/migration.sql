-- Inflect Business P08.2: CRM's team inbox. Conversations and messages read
-- from a mailbox connection, and the synthetic provider's own mailbox. See
-- prisma/schema/crm-channels.prisma.

-- CreateEnum
CREATE TYPE "CrmMailDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "CrmMailThreadVisibility" AS ENUM ('SHARED', 'PRIVATE');

-- CreateEnum
CREATE TYPE "CrmMailThreadStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "CrmMailThread" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "providerThreadId" TEXT NOT NULL,
    "threadSubject" TEXT,
    "visibility" "CrmMailThreadVisibility" NOT NULL DEFAULT 'SHARED',
    "privateReason" TEXT,
    "status" "CrmMailThreadStatus" NOT NULL DEFAULT 'OPEN',
    "assigneeUserId" TEXT,
    "accountId" TEXT,
    "personId" TEXT,
    "linkedAt" TIMESTAMP(3),
    "linkedByUserId" TEXT,
    "sharedAt" TIMESTAMP(3),
    "sharedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "firstMessageAt" TIMESTAMP(3) NOT NULL,
    "lastMessageAt" TIMESTAMP(3) NOT NULL,
    "lastInboundAt" TIMESTAMP(3),
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMailThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMailMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "direction" "CrmMailDirection" NOT NULL,
    "senderAddress" TEXT NOT NULL,
    "senderHash" TEXT,
    "recipientAddresses" TEXT NOT NULL,
    "messageSubject" TEXT,
    "messageBody" TEXT,
    "bodyRemovedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmChannelFixtureMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "providerThreadId" TEXT NOT NULL,
    "direction" "CrmMailDirection" NOT NULL,
    "fixtureSender" TEXT NOT NULL,
    "fixtureRecipients" TEXT[],
    "fixtureSubject" TEXT,
    "fixtureBody" TEXT,
    "fixtureSentAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmChannelFixtureMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMailThread_tenantId_connectionId_lastMessageAt_idx" ON "CrmMailThread"("tenantId", "connectionId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "CrmMailThread_tenantId_assigneeUserId_idx" ON "CrmMailThread"("tenantId", "assigneeUserId");

-- CreateIndex
CREATE INDEX "CrmMailThread_tenantId_accountId_idx" ON "CrmMailThread"("tenantId", "accountId");

-- CreateIndex
CREATE INDEX "CrmMailThread_tenantId_personId_idx" ON "CrmMailThread"("tenantId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailThread_tenantId_id_key" ON "CrmMailThread"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailThread_tenantId_connectionId_providerThreadId_key" ON "CrmMailThread"("tenantId", "connectionId", "providerThreadId");

-- CreateIndex
CREATE INDEX "CrmMailMessage_tenantId_threadId_sentAt_idx" ON "CrmMailMessage"("tenantId", "threadId", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailMessage_tenantId_id_key" ON "CrmMailMessage"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailMessage_tenantId_connectionId_providerMessageId_key" ON "CrmMailMessage"("tenantId", "connectionId", "providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmChannelFixtureMessage_tenantId_id_key" ON "CrmChannelFixtureMessage"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmChannelFixtureMessage_tenantId_connectionId_seq_key" ON "CrmChannelFixtureMessage"("tenantId", "connectionId", "seq");

-- AddForeignKey
ALTER TABLE "CrmMailThread" ADD CONSTRAINT "CrmMailThread_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailThread" ADD CONSTRAINT "CrmMailThread_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailThread" ADD CONSTRAINT "CrmMailThread_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailThread" ADD CONSTRAINT "CrmMailThread_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailMessage" ADD CONSTRAINT "CrmMailMessage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailMessage" ADD CONSTRAINT "CrmMailMessage_tenantId_threadId_fkey" FOREIGN KEY ("tenantId", "threadId") REFERENCES "CrmMailThread"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmChannelFixtureMessage" ADD CONSTRAINT "CrmChannelFixtureMessage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmChannelFixtureMessage" ADD CONSTRAINT "CrmChannelFixtureMessage_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- ─── Shape ──────────────────────────────────────────────────────────────────
-- A conversation is private exactly when it names why; a reviewer's share
-- stamp is only on a shared one; it is closed exactly when it says by whom; it
-- is linked exactly when it names an account or a person.
ALTER TABLE "CrmMailThread" ADD CONSTRAINT "CrmMailThread_shape"
    CHECK (
        "providerThreadId" ~ '^[^[:cntrl:]]{1,200}$'
        AND "version" >= 1
        AND "messageCount" >= 0
        AND "lastMessageAt" >= "firstMessageAt"
        AND ("lastInboundAt" IS NULL OR "lastInboundAt" BETWEEN "firstMessageAt" AND "lastMessageAt")
        AND (("visibility" = 'PRIVATE') = ("privateReason" IS NOT NULL))
        AND ("privateReason" IS NULL OR "privateReason" IN ('AMBIGUOUS_SENDER', 'PRIVATE_RECORD'))
        AND (("sharedAt" IS NULL) = ("sharedByUserId" IS NULL))
        AND ("visibility" = 'SHARED' OR "sharedAt" IS NULL)
        AND (("status" = 'CLOSED') = ("closedAt" IS NOT NULL))
        AND (("closedAt" IS NULL) = ("closedByUserId" IS NULL))
        AND (("linkedAt" IS NULL) = ("accountId" IS NULL AND "personId" IS NULL))
        AND ("linkedByUserId" IS NULL OR "linkedAt" IS NOT NULL)
    );

-- A message keeps its body or says when it was removed, never both.
ALTER TABLE "CrmMailMessage" ADD CONSTRAINT "CrmMailMessage_shape"
    CHECK (
        "providerMessageId" ~ '^[^[:cntrl:]]{1,200}$'
        AND ("senderHash" IS NULL OR "senderHash" ~ '^[0-9a-f]{64}$')
        AND ("bodyRemovedAt" IS NULL OR "messageBody" IS NULL)
    );

ALTER TABLE "CrmChannelFixtureMessage" ADD CONSTRAINT "CrmChannelFixtureMessage_shape"
    CHECK (
        "seq" >= 1
        AND "providerMessageId" ~ '^[^[:cntrl:]]{1,200}$'
        AND "providerThreadId" ~ '^[^[:cntrl:]]{1,200}$'
        AND "fixtureRecipients" IS NOT NULL
        AND array_position("fixtureRecipients", NULL) IS NULL
    );

-- ─── A conversation starts fresh and every change moves its version ───────
-- It is created at version 1, open, unassigned, never shared, linked only by
-- the synchronisation. Its workspace, connection, provider id and creation
-- never change, its count never falls, its first message only moves earlier,
-- and every change moves the version by one, apart from the key-rotation
-- sweeps' re-wrap of its encrypted subject.
CREATE OR REPLACE FUNCTION crm_mail_thread_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'OPEN' OR NEW."assigneeUserId" IS NOT NULL
           OR NEW."sharedAt" IS NOT NULL OR NEW."linkedByUserId" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_THREAD_FRESH: a conversation starts at version 1, open, unassigned and never shared';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'threadSubject' - 'updatedAt') = (to_jsonb(OLD) - 'threadSubject' - 'updatedAt')
       AND (NEW."threadSubject" IS NOT DISTINCT FROM OLD."threadSubject"
            OR (OLD."threadSubject" ~ '^v[12]:' AND NEW."threadSubject" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."connectionId" IS DISTINCT FROM OLD."connectionId"
       OR NEW."providerThreadId" IS DISTINCT FROM OLD."providerThreadId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_FROZEN: a conversation''s connection, provider id and creation are never changed';
    END IF;
    IF NEW."messageCount" < OLD."messageCount" OR NEW."firstMessageAt" > OLD."firstMessageAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_HISTORY: a conversation never loses a message';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MAIL_THREAD_VERSION: a change to a conversation moves its version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_mail_thread_guard ON "CrmMailThread";
CREATE TRIGGER crm_mail_thread_guard
    BEFORE INSERT OR UPDATE ON "CrmMailThread"
    FOR EACH ROW EXECUTE FUNCTION crm_mail_thread_guard();

-- ─── A message is written once, and only its body can be removed ──────────
-- It belongs to its conversation's connection and arrives with whatever body
-- the connection may keep. Afterwards the one change is removing the body
-- (stamped once), apart from the key-rotation sweeps' re-wrap.
CREATE OR REPLACE FUNCTION crm_mail_message_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    thread_connection text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "connectionId" INTO thread_connection FROM "CrmMailThread"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."threadId";
        IF thread_connection IS DISTINCT FROM NEW."connectionId" THEN
            RAISE EXCEPTION 'CRM_MAIL_MESSAGE_CONNECTION: a message belongs to its conversation''s connection';
        END IF;
        IF NEW."bodyRemovedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_MESSAGE_FRESH: a message is written with its body or without one, never as removed';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'senderAddress' - 'recipientAddresses' - 'messageSubject' - 'messageBody')
           = (to_jsonb(OLD) - 'senderAddress' - 'recipientAddresses' - 'messageSubject' - 'messageBody')
       AND (NEW."senderAddress" IS NOT DISTINCT FROM OLD."senderAddress"
            OR (OLD."senderAddress" ~ '^v[12]:' AND NEW."senderAddress" ~ '^v2:'))
       AND (NEW."recipientAddresses" IS NOT DISTINCT FROM OLD."recipientAddresses"
            OR (OLD."recipientAddresses" ~ '^v[12]:' AND NEW."recipientAddresses" ~ '^v2:'))
       AND (NEW."messageSubject" IS NOT DISTINCT FROM OLD."messageSubject"
            OR (OLD."messageSubject" ~ '^v[12]:' AND NEW."messageSubject" ~ '^v2:'))
       AND (NEW."messageBody" IS NOT DISTINCT FROM OLD."messageBody"
            OR (OLD."messageBody" ~ '^v[12]:' AND NEW."messageBody" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    IF OLD."bodyRemovedAt" IS NULL AND NEW."bodyRemovedAt" IS NOT NULL AND NEW."messageBody" IS NULL
       AND (to_jsonb(NEW) - 'messageBody' - 'bodyRemovedAt') = (to_jsonb(OLD) - 'messageBody' - 'bodyRemovedAt') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CRM_MAIL_MESSAGE_WRITTEN_ONCE: a message is never changed, apart from removing its body';
END;
$$;
DROP TRIGGER IF EXISTS crm_mail_message_guard ON "CrmMailMessage";
CREATE TRIGGER crm_mail_message_guard
    BEFORE INSERT OR UPDATE ON "CrmMailMessage"
    FOR EACH ROW EXECUTE FUNCTION crm_mail_message_guard();

-- ─── The synthetic mailbox is written once ──────────────────────────────────
CREATE OR REPLACE FUNCTION crm_channel_fixture_message_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_CHANNEL_FIXTURE_WRITTEN_ONCE: a synthetic mailbox message is never changed';
END;
$$;
DROP TRIGGER IF EXISTS crm_channel_fixture_message_guard ON "CrmChannelFixtureMessage";
CREATE TRIGGER crm_channel_fixture_message_guard
    BEFORE UPDATE ON "CrmChannelFixtureMessage"
    FOR EACH ROW EXECUTE FUNCTION crm_channel_fixture_message_guard();

-- Never deleted by the application, and the synthetic mailbox never changed.
-- A tenant purge, run by the owning role, removes them with the tenant.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmMailThread" TO app_user;
        REVOKE DELETE ON "CrmMailThread" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmMailMessage" TO app_user;
        REVOKE DELETE ON "CrmMailMessage" FROM app_user;
        GRANT SELECT, INSERT ON "CrmChannelFixtureMessage" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmChannelFixtureMessage" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmMailThread', 'CrmMailMessage', 'CrmChannelFixtureMessage'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format('CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))'
            ' WITH CHECK (current_setting(''role'') != ''app_user'' OR ''CRM'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))', t);
    END LOOP;
END
$$;
