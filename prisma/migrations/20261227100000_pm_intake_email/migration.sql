-- Islestone module A9c: inbound email and blocked senders (module map;
-- Islestone's 20261201120100_intake_email, same licensor; its owner decisions
-- 87, 98, 99 and 120 to 123).
--
-- 1) Prisma's DDL: a project's email address (its token global, resolved
--    before any workspace is known); an emailed request's sender check, reply
--    token (global), Message-ID hash and count of attachments not kept; the
--    follow-ups, the blocked senders and the inbound deliveries (the
--    provider's two ids global, so a repeat delivery is a no-op).
-- 2) One workspace-wide block per address.
-- 3) The CHECKs. One of A9b's is replaced: a request from outside named no
--    member, and an email from a verified member's address names them.
-- 4) Grants. No UPDATE on a blocked sender (a hash and stamps, nothing the
--    key rotations re-wrap), no DELETE on a follow-up (it leaves with its
--    request).
-- 5) Row-level security with the module-visibility policy.
-- The acknowledgement's email type is P9's (20261218200100).

-- ─── 1) Prisma DDL ────────────────────────────────────────────────

CREATE TYPE "pm"."IntakeSenderCheck" AS ENUM ('VERIFIED', 'FAILED', 'NONE');

CREATE TYPE "pm"."IntakeInboundStatus" AS ENUM ('PENDING', 'PROCESSED', 'DROPPED', 'FAILED');

ALTER TABLE "pm"."ProjectIntake" ADD COLUMN     "emailEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "emailToken" TEXT,
ADD COLUMN     "emailTokenRotatedAt" TIMESTAMP(3);

ALTER TABLE "pm"."IntakeRequest" ADD COLUMN     "attachmentsDropped" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "replyToken" TEXT,
ADD COLUMN     "senderCheck" "pm"."IntakeSenderCheck",
ADD COLUMN     "sourceDedupeHash" TEXT;

CREATE TABLE "pm"."IntakeFollowUp" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "followUpBody" TEXT NOT NULL,
    "sourceDedupeHash" TEXT NOT NULL,
    "attachmentsDropped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntakeFollowUp_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."IntakeBlockedSender" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT,
    "addressHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntakeBlockedSender_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pm"."IntakeInboundEmail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "svixId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "status" "pm"."IntakeInboundStatus" NOT NULL DEFAULT 'PENDING',
    "outcome" TEXT,
    "senderAddressHash" TEXT,
    "replyToken" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "requestId" TEXT,
    "followUpId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "IntakeInboundEmail_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "IntakeFollowUp_tenantId_requestId_createdAt_idx" ON "pm"."IntakeFollowUp"("tenantId", "requestId", "createdAt");

CREATE UNIQUE INDEX "IntakeFollowUp_tenantId_sourceDedupeHash_key" ON "pm"."IntakeFollowUp"("tenantId", "sourceDedupeHash");

CREATE INDEX "IntakeBlockedSender_tenantId_projectId_createdAt_idx" ON "pm"."IntakeBlockedSender"("tenantId", "projectId", "createdAt");

CREATE INDEX "IntakeBlockedSender_tenantId_addressHash_idx" ON "pm"."IntakeBlockedSender"("tenantId", "addressHash");

CREATE UNIQUE INDEX "IntakeBlockedSender_tenantId_projectId_addressHash_key" ON "pm"."IntakeBlockedSender"("tenantId", "projectId", "addressHash");

CREATE UNIQUE INDEX "IntakeInboundEmail_svixId_key" ON "pm"."IntakeInboundEmail"("svixId");

CREATE UNIQUE INDEX "IntakeInboundEmail_emailId_key" ON "pm"."IntakeInboundEmail"("emailId");

CREATE INDEX "IntakeInboundEmail_tenantId_projectId_createdAt_idx" ON "pm"."IntakeInboundEmail"("tenantId", "projectId", "createdAt");

CREATE INDEX "IntakeInboundEmail_tenantId_projectId_senderAddressHash_cre_idx" ON "pm"."IntakeInboundEmail"("tenantId", "projectId", "senderAddressHash", "createdAt");

CREATE INDEX "IntakeInboundEmail_tenantId_createdAt_idx" ON "pm"."IntakeInboundEmail"("tenantId", "createdAt");

CREATE UNIQUE INDEX "ProjectIntake_emailToken_key" ON "pm"."ProjectIntake"("emailToken");

CREATE UNIQUE INDEX "IntakeRequest_replyToken_key" ON "pm"."IntakeRequest"("replyToken");

CREATE UNIQUE INDEX "IntakeRequest_tenantId_sourceDedupeHash_key" ON "pm"."IntakeRequest"("tenantId", "sourceDedupeHash");

ALTER TABLE "pm"."IntakeFollowUp" ADD CONSTRAINT "IntakeFollowUp_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."IntakeFollowUp" ADD CONSTRAINT "IntakeFollowUp_requestId_tenantId_fkey" FOREIGN KEY ("requestId", "tenantId") REFERENCES "pm"."IntakeRequest"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."IntakeBlockedSender" ADD CONSTRAINT "IntakeBlockedSender_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."IntakeBlockedSender" ADD CONSTRAINT "IntakeBlockedSender_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."IntakeInboundEmail" ADD CONSTRAINT "IntakeInboundEmail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "public"."Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pm"."IntakeInboundEmail" ADD CONSTRAINT "IntakeInboundEmail_projectId_tenantId_fkey" FOREIGN KEY ("projectId", "tenantId") REFERENCES "pm"."Project"("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── 2) One workspace-wide block per address ──────────────────────
-- The unique index above reads NULL projects as distinct.
CREATE UNIQUE INDEX "IntakeBlockedSender_workspace_unique"
    ON "pm"."IntakeBlockedSender"("tenantId", "addressHash") WHERE "projectId" IS NULL;

-- ─── 3) CHECKs ────────────────────────────────────────────────────

-- An address takes mail only with a token.
ALTER TABLE "pm"."ProjectIntake" ADD CONSTRAINT "ProjectIntake_email_needs_token"
    CHECK (NOT "emailEnabled" OR "emailToken" IS NOT NULL);

-- An emailed request carries its sender check; nothing else does.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_sender_check_with_email"
    CHECK (("channel" = 'EMAIL') = ("senderCheck" IS NOT NULL));
-- A reply address and a Message-ID belong to an emailed request.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_email_tokens"
    CHECK ("channel" = 'EMAIL' OR ("replyToken" IS NULL AND "sourceDedupeHash" IS NULL));
-- Only a verified sender is ever written to.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_email_updates_need_verified"
    CHECK ("channel" <> 'EMAIL' OR NOT "updatesRequested" OR "senderCheck" = 'VERIFIED');
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_attachments_dropped_nonnegative"
    CHECK ("attachmentsDropped" >= 0);
-- A request from outside names a member only when it is an email from a
-- verified sender (IS NOT DISTINCT FROM: a NULL check refuses, never passes).
ALTER TABLE "pm"."IntakeRequest" DROP CONSTRAINT "IntakeRequest_outside_names_no_member";
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_outside_names_no_member"
    CHECK ("channel" = 'INTERNAL_FORM' OR "requesterUserId" IS NULL OR "senderCheck" IS NOT DISTINCT FROM 'VERIFIED');

ALTER TABLE "pm"."IntakeFollowUp" ADD CONSTRAINT "IntakeFollowUp_body_present"
    CHECK (char_length("followUpBody") >= 1);
ALTER TABLE "pm"."IntakeFollowUp" ADD CONSTRAINT "IntakeFollowUp_attachments_dropped_nonnegative"
    CHECK ("attachmentsDropped" >= 0);

-- A dropped or failed delivery names why; a pending one names nothing.
ALTER TABLE "pm"."IntakeInboundEmail" ADD CONSTRAINT "IntakeInboundEmail_dropped_has_outcome"
    CHECK ("status" NOT IN ('DROPPED', 'FAILED') OR "outcome" IS NOT NULL);
ALTER TABLE "pm"."IntakeInboundEmail" ADD CONSTRAINT "IntakeInboundEmail_pending_has_no_outcome"
    CHECK ("status" <> 'PENDING' OR "outcome" IS NULL);

-- ─── 4) Grants ────────────────────────────────────────────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "pm"."IntakeFollowUp" TO app_user;
        GRANT SELECT, INSERT, DELETE ON "pm"."IntakeBlockedSender" TO app_user;
        GRANT SELECT, INSERT, UPDATE, DELETE ON "pm"."IntakeInboundEmail" TO app_user;
    END IF;
END
$$;

-- ─── 5) Row-level security ────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['IntakeFollowUp', 'IntakeBlockedSender', 'IntakeInboundEmail']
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
