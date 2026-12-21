-- Islestone module A9b: a public intake form's requester (their name and
-- address, both encrypted by the manifest, the address matched by its keyed
-- hash), whether they asked for updates and confirmed the address, the
-- confirmation link's token hash, and the form token's nonce, one request per
-- token. The CHECKs keep the columns in step whatever writes them. No new
-- table, so no new grant or policy: "IntakeRequest" keeps A8a's.

ALTER TABLE "pm"."IntakeRequest" ADD COLUMN     "confirmTokenHash" TEXT,
ADD COLUMN     "formTokenNonce" TEXT,
ADD COLUMN     "requesterAddress" TEXT,
ADD COLUMN     "requesterAddressHash" TEXT,
ADD COLUMN     "requesterDisplayName" TEXT,
ADD COLUMN     "updatesConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "updatesRequested" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "IntakeRequest_confirmTokenHash_key" ON "pm"."IntakeRequest"("confirmTokenHash");
CREATE INDEX "IntakeRequest_tenantId_requesterAddressHash_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "requesterAddressHash", "createdAt");
CREATE INDEX "IntakeRequest_tenantId_channel_createdAt_idx" ON "pm"."IntakeRequest"("tenantId", "channel", "createdAt");
CREATE UNIQUE INDEX "IntakeRequest_tenantId_formTokenNonce_key" ON "pm"."IntakeRequest"("tenantId", "formTokenNonce");

-- A public form's request names the form it answered (forms are archived,
-- never deleted; a project's purge removes its forms and requests together).
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_public_has_form"
    CHECK ("channel" <> 'PUBLIC_FORM' OR "formId" IS NOT NULL);
-- A request from outside names no member.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_outside_names_no_member"
    CHECK ("channel" = 'INTERNAL_FORM' OR "requesterUserId" IS NULL);
-- Only a request from outside carries a requester's name or address.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_requester_from_outside"
    CHECK ("channel" <> 'INTERNAL_FORM' OR ("requesterDisplayName" IS NULL AND "requesterAddress" IS NULL));
-- An address and its hash, both or neither.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_address_with_hash"
    CHECK (("requesterAddress" IS NULL) = ("requesterAddressHash" IS NULL));
-- Updates need an address; a confirmation needs updates asked for.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_updates_need_address"
    CHECK (NOT "updatesRequested" OR "requesterAddress" IS NOT NULL);
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_confirmed_was_requested"
    CHECK ("updatesConfirmedAt" IS NULL OR "updatesRequested");
-- A form token and a confirmation link belong to a public form's request.
ALTER TABLE "pm"."IntakeRequest" ADD CONSTRAINT "IntakeRequest_public_tokens"
    CHECK ("channel" = 'PUBLIC_FORM' OR ("formTokenNonce" IS NULL AND "confirmTokenHash" IS NULL));
