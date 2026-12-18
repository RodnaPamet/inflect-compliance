-- Inflect Business P08.2: CRM's reply outbox. A reply written on an inbox
-- conversation, held until the send job sends it, re-checked at send, and
-- settled once. See prisma/schema/crm-channels.prisma.


-- CreateEnum
CREATE TYPE "CrmMailReplyStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SUPPRESSED', 'CANCELLED', 'UNKNOWN', 'RESOLVED_SENT', 'RESOLVED_NOT_SENT');

-- CreateEnum
CREATE TYPE "CrmMailDeliveryState" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- CreateTable
CREATE TABLE "CrmMailReply" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "inReplyToMessageId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "replyRecipient" TEXT NOT NULL,
    "replyRecipientHash" TEXT NOT NULL,
    "replySubject" TEXT NOT NULL,
    "replyBody" TEXT,
    "bodyRemovedAt" TIMESTAMP(3),
    "status" "CrmMailReplyStatus" NOT NULL DEFAULT 'QUEUED',
    "outcomeCode" TEXT,
    "sendingAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "sentMessageId" TEXT,
    "deliveryState" "CrmMailDeliveryState",
    "deliveryCheckedAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMailReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMailReply_tenantId_threadId_createdAt_idx" ON "CrmMailReply"("tenantId", "threadId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmMailReply_tenantId_connectionId_status_idx" ON "CrmMailReply"("tenantId", "connectionId", "status");

-- CreateIndex
CREATE INDEX "CrmMailReply_tenantId_inReplyToMessageId_idx" ON "CrmMailReply"("tenantId", "inReplyToMessageId");

-- CreateIndex
CREATE INDEX "CrmMailReply_tenantId_sentMessageId_idx" ON "CrmMailReply"("tenantId", "sentMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailReply_tenantId_id_key" ON "CrmMailReply"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMailReply_tenantId_commandId_key" ON "CrmMailReply"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmChannelConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_tenantId_threadId_fkey" FOREIGN KEY ("tenantId", "threadId") REFERENCES "CrmMailThread"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_tenantId_inReplyToMessageId_fkey" FOREIGN KEY ("tenantId", "inReplyToMessageId") REFERENCES "CrmMailMessage"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_tenantId_sentMessageId_fkey" FOREIGN KEY ("tenantId", "sentMessageId") REFERENCES "CrmMailMessage"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;



-- ─── Shape ──────────────────────────────────────────────────────────────────
-- Each state carries exactly what it settled with. A reply refused before it
-- was claimed never names a sending time; one the provider failed always
-- does. Only a sent reply names the provider's message, CRM's copy and a
-- delivery; an UNKNOWN reply, and its resolution, says why it was unknown.
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_shape"
    CHECK (
        "commandId" ~ '^[A-Za-z0-9._:-]{8,200}$'
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "replyRecipientHash" ~ '^[0-9a-f]{64}$'
        AND "version" >= 1
        AND ("bodyRemovedAt" IS NULL OR "replyBody" IS NULL)
        AND ("providerMessageId" IS NULL OR "providerMessageId" ~ '^[^[:cntrl:]]{1,200}$')
        AND ("outcomeCode" IS NULL OR "outcomeCode" IN (
                'AUTHOR_NOT_ALLOWED', 'CONNECTION_REVOKED', 'CONNECTION_PAUSED', 'SENDING_NOT_GRANTED',
                'PROVIDER_REFUSED', 'GRANT_REVOKED', 'PROVIDER_UNAVAILABLE',
                'RECIPIENT_SUPPRESSED',
                'TIMEOUT', 'UNEXPECTED_ANSWER', 'STALLED'))
        AND (("status" IN ('QUEUED', 'SENDING', 'SENT', 'CANCELLED')) = ("outcomeCode" IS NULL))
        AND ("status" <> 'SUPPRESSED' OR "outcomeCode" = 'RECIPIENT_SUPPRESSED')
        AND ("status" NOT IN ('UNKNOWN', 'RESOLVED_SENT', 'RESOLVED_NOT_SENT')
             OR "outcomeCode" IN ('TIMEOUT', 'UNEXPECTED_ANSWER', 'STALLED'))
        AND ("status" <> 'FAILED'
             OR ("sendingAt" IS NULL AND "outcomeCode" IN ('AUTHOR_NOT_ALLOWED', 'CONNECTION_REVOKED', 'CONNECTION_PAUSED', 'SENDING_NOT_GRANTED'))
             OR ("sendingAt" IS NOT NULL AND "outcomeCode" IN ('PROVIDER_REFUSED', 'GRANT_REVOKED', 'PROVIDER_UNAVAILABLE')))
        AND ("status" NOT IN ('QUEUED', 'CANCELLED', 'SUPPRESSED') OR "sendingAt" IS NULL)
        AND ("status" NOT IN ('SENDING', 'SENT', 'UNKNOWN', 'RESOLVED_SENT', 'RESOLVED_NOT_SENT') OR "sendingAt" IS NOT NULL)
        AND (("status" IN ('QUEUED', 'SENDING')) = ("settledAt" IS NULL))
        AND (("status" = 'SENT') = ("providerMessageId" IS NOT NULL))
        AND (("status" = 'SENT') = ("sentMessageId" IS NOT NULL))
        AND (("status" = 'SENT') = ("deliveryState" IS NOT NULL))
        AND ("deliveryCheckedAt" IS NULL OR "deliveryState" IS NOT NULL)
        AND (("status" = 'CANCELLED') = ("cancelledByUserId" IS NOT NULL))
        AND (("status" IN ('RESOLVED_SENT', 'RESOLVED_NOT_SENT')) = ("resolvedAt" IS NOT NULL))
        AND (("resolvedAt" IS NULL) = ("resolvedByUserId" IS NULL))
    );

-- ─── A reply is written queued and settles once ─────────────────────────────
-- Written QUEUED at version 1 with its text and nothing settled, on its
-- conversation's connection, answering an inbound message of that
-- conversation. Afterwards its author, conversation, recipient, subject and
-- command never change. It moves QUEUED → SENDING, FAILED, SUPPRESSED or
-- CANCELLED; SENDING → SENT, FAILED or UNKNOWN; UNKNOWN → RESOLVED_SENT or
-- RESOLVED_NOT_SENT (keeping why it was unknown), the version rising by one
-- each time, and a sending time once stamped never moves. A sent reply names
-- the OUTBOUND copy of the provider's message on its connection. Without a
-- step, only a sent reply's delivery moves (PENDING to DELIVERED or FAILED,
-- then final), its text may be removed (stamped once), and the key-rotation
-- sweeps may re-wrap the encrypted columns; none of these moves the version.
CREATE OR REPLACE FUNCTION crm_mail_reply_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    thread_connection text;
    answered record;
    core_old jsonb;
    core_new jsonb;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status"::text <> 'QUEUED' OR NEW."version" <> 1 OR NEW."replyBody" IS NULL OR NEW."bodyRemovedAt" IS NOT NULL
           OR NEW."outcomeCode" IS NOT NULL OR NEW."sendingAt" IS NOT NULL OR NEW."settledAt" IS NOT NULL
           OR NEW."providerMessageId" IS NOT NULL OR NEW."sentMessageId" IS NOT NULL
           OR NEW."deliveryState" IS NOT NULL OR NEW."deliveryCheckedAt" IS NOT NULL
           OR NEW."cancelledByUserId" IS NOT NULL OR NEW."resolvedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FRESH: a reply is written queued, at version 1, with its text and nothing settled';
        END IF;
        SELECT "connectionId" INTO thread_connection FROM "CrmMailThread"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."threadId";
        IF thread_connection IS DISTINCT FROM NEW."connectionId" THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_CONNECTION: a reply is sent from its conversation''s mailbox';
        END IF;
        SELECT "threadId", "direction" INTO answered FROM "CrmMailMessage"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."inReplyToMessageId";
        IF NOT FOUND OR answered."threadId" <> NEW."threadId" OR answered."direction"::text <> 'INBOUND' THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_ANSWERS: a reply answers an inbound message of its conversation';
        END IF;
        RETURN NEW;
    END IF;

    core_old := to_jsonb(OLD) - 'replyRecipient' - 'replySubject' - 'replyBody' - 'bodyRemovedAt' - 'updatedAt';
    core_new := to_jsonb(NEW) - 'replyRecipient' - 'replySubject' - 'replyBody' - 'bodyRemovedAt' - 'updatedAt';

    -- No step: a re-wrap, or removing the text, and nothing else.
    IF core_new = core_old THEN
        IF NOT (NEW."replyRecipient" IS NOT DISTINCT FROM OLD."replyRecipient"
                OR (OLD."replyRecipient" ~ '^v[12]:' AND NEW."replyRecipient" ~ '^v2:'))
           OR NOT (NEW."replySubject" IS NOT DISTINCT FROM OLD."replySubject"
                   OR (OLD."replySubject" ~ '^v[12]:' AND NEW."replySubject" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s recipient and subject are never changed';
        END IF;
        IF OLD."bodyRemovedAt" IS NULL AND NEW."bodyRemovedAt" IS NOT NULL AND NEW."replyBody" IS NULL THEN
            RETURN NEW;
        END IF;
        IF NEW."bodyRemovedAt" IS DISTINCT FROM OLD."bodyRemovedAt"
           OR NOT (NEW."replyBody" IS NOT DISTINCT FROM OLD."replyBody"
                   OR (OLD."replyBody" ~ '^v[12]:' AND NEW."replyBody" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s text is never changed, only removed';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."replyRecipient" IS DISTINCT FROM OLD."replyRecipient" OR NEW."replySubject" IS DISTINCT FROM OLD."replySubject"
       OR NEW."replyBody" IS DISTINCT FROM OLD."replyBody" OR NEW."bodyRemovedAt" IS DISTINCT FROM OLD."bodyRemovedAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s text is never changed with a step';
    END IF;
    IF (core_new - 'status' - 'outcomeCode' - 'sendingAt' - 'settledAt' - 'providerMessageId' - 'sentMessageId'
            - 'deliveryState' - 'deliveryCheckedAt' - 'cancelledByUserId' - 'resolvedByUserId' - 'resolvedAt' - 'version')
       IS DISTINCT FROM
       (core_old - 'status' - 'outcomeCode' - 'sendingAt' - 'settledAt' - 'providerMessageId' - 'sentMessageId'
            - 'deliveryState' - 'deliveryCheckedAt' - 'cancelledByUserId' - 'resolvedByUserId' - 'resolvedAt' - 'version') THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_FROZEN: a reply''s author, conversation and command are never changed';
    END IF;

    -- A sent reply's delivery: PENDING, then DELIVERED or FAILED once; no version.
    IF NEW."status" = OLD."status" THEN
        IF OLD."status"::text <> 'SENT' OR NEW."version" <> OLD."version"
           OR (core_new - 'deliveryState' - 'deliveryCheckedAt') IS DISTINCT FROM (core_old - 'deliveryState' - 'deliveryCheckedAt')
           OR NEW."deliveryCheckedAt" IS NULL
           OR (OLD."deliveryState"::text <> 'PENDING' AND NEW."deliveryState" IS DISTINCT FROM OLD."deliveryState") THEN
            RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: only a sent reply''s pending delivery moves without a step';
        END IF;
        RETURN NEW;
    END IF;

    IF NOT ((OLD."status"::text = 'QUEUED' AND NEW."status"::text IN ('SENDING', 'FAILED', 'SUPPRESSED', 'CANCELLED'))
            OR (OLD."status"::text = 'SENDING' AND NEW."status"::text IN ('SENT', 'FAILED', 'UNKNOWN'))
            OR (OLD."status"::text = 'UNKNOWN' AND NEW."status"::text IN ('RESOLVED_SENT', 'RESOLVED_NOT_SENT'))) THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a reply does not take that step';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: every step moves the version by one';
    END IF;
    IF OLD."sendingAt" IS NOT NULL AND NEW."sendingAt" IS DISTINCT FROM OLD."sendingAt" THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a reply''s sending time never moves';
    END IF;
    IF OLD."status"::text = 'UNKNOWN'
       AND (NEW."outcomeCode" IS DISTINCT FROM OLD."outcomeCode" OR NEW."settledAt" IS DISTINCT FROM OLD."settledAt") THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_STEP: a resolution keeps why the reply was unknown';
    END IF;
    IF NEW."status"::text = 'SENT'
       AND NOT EXISTS (SELECT 1 FROM "CrmMailMessage"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."sentMessageId"
                          AND "connectionId" = NEW."connectionId" AND "direction" = 'OUTBOUND'
                          AND "providerMessageId" = NEW."providerMessageId") THEN
        RAISE EXCEPTION 'CRM_MAIL_REPLY_SENT_COPY: a sent reply names the outbound copy of the provider''s message';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_mail_reply_guard ON "CrmMailReply";
CREATE TRIGGER crm_mail_reply_guard
    BEFORE INSERT OR UPDATE ON "CrmMailReply"
    FOR EACH ROW EXECUTE FUNCTION crm_mail_reply_guard();

-- Never deleted by the application. A tenant purge, run by the owning role,
-- removes them with the tenant.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmMailReply" TO app_user;
        REVOKE DELETE ON "CrmMailReply" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmMailReply'] LOOP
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
