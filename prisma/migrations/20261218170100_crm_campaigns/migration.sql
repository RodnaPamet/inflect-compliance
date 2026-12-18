-- Inflect Business P09.2a: a campaign's message, its frozen audience, its
-- decisions and its approval, and the simulated sink a test send goes to.
--
-- A campaign moves only by a recorded decision; its message is a revision
-- written once; its audience is frozen once, every candidate kept with its
-- decision; an approval binds the revision's content hash and the audience's
-- hash and is never given by whoever wrote, froze or submitted it, and a new
-- revision withdraws it. Nothing here reaches a mail provider: the sink keeps
-- what it accepted and sends nothing. No workspace in production holds CRM.

-- CreateEnum
CREATE TYPE "CrmCampaignDecisionKind" AS ENUM ('FREEZE', 'REVISE', 'SUBMIT', 'WITHDRAW', 'APPROVE', 'RETURN', 'START', 'PAUSE', 'RESUME', 'CANCEL', 'COMPLETE', 'ARCHIVE');

-- CreateEnum
CREATE TYPE "CrmCampaignAudienceDecision" AS ENUM ('ELIGIBLE', 'RESTRICTED', 'NO_ADDRESS', 'DUPLICATE_ADDRESS', 'SUPPRESSED', 'NO_CONSENT_RECORDED', 'WITHDRAWN_FOR_PURPOSE', 'WITHDRAWN_FROM_EVERY_PURPOSE');

-- AlterTable
ALTER TABLE "CrmCampaign" ADD COLUMN     "approvedRevisionId" TEXT,
ADD COLUMN     "audienceHash" TEXT,
ADD COLUMN     "currentRevisionId" TEXT,
ADD COLUMN     "eligibleCount" INTEGER,
ADD COLUMN     "audienceFrozenAt" TIMESTAMP(3),
ADD COLUMN     "frozenByUserId" TEXT,
ADD COLUMN     "outsideSegmentCount" INTEGER,
ADD COLUMN     "recipientCount" INTEGER;

-- CreateTable
CREATE TABLE "CrmCampaignRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "mergeVersion" TEXT NOT NULL,
    "revisionSubjectBg" TEXT NOT NULL,
    "revisionSubjectEn" TEXT NOT NULL,
    "revisionBodyBg" TEXT NOT NULL,
    "revisionBodyEn" TEXT NOT NULL,
    "formId" TEXT,
    "formPageUrl" TEXT,
    "reviewPageUrl" TEXT,
    "contentHash" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCampaignRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaignDecision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "decisionNumber" INTEGER NOT NULL,
    "kind" "CrmCampaignDecisionKind" NOT NULL,
    "fromStatus" "CrmCampaignStatus" NOT NULL,
    "toStatus" "CrmCampaignStatus" NOT NULL,
    "revisionId" TEXT,
    "contentHash" TEXT,
    "audienceHash" TEXT,
    "decidedByUserId" TEXT,
    "decisionCode" TEXT,
    "commandId" TEXT,
    "commandFingerprint" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCampaignDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaignTestSend" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "sinkMessageId" TEXT NOT NULL,
    "renderedHash" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCampaignTestSend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaignRecipient" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "personId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "contactHash" TEXT,
    "decision" "CrmCampaignAudienceDecision" NOT NULL,
    "frozenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmCampaignRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMarketingSinkMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "deliveryKey" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "purposeKey" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "contactHash" TEXT,
    "testUserId" TEXT,
    "renderedHash" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMarketingSinkMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmCampaignRevision_tenantId_formId_idx" ON "CrmCampaignRevision"("tenantId", "formId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRevision_tenantId_id_key" ON "CrmCampaignRevision"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRevision_tenantId_campaignId_revisionNumber_key" ON "CrmCampaignRevision"("tenantId", "campaignId", "revisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRevision_tenantId_commandId_key" ON "CrmCampaignRevision"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmCampaignDecision_tenantId_decidedAt_idx" ON "CrmCampaignDecision"("tenantId", "decidedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDecision_tenantId_id_key" ON "CrmCampaignDecision"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDecision_tenantId_campaignId_decisionNumber_key" ON "CrmCampaignDecision"("tenantId", "campaignId", "decisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDecision_tenantId_commandId_key" ON "CrmCampaignDecision"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmCampaignTestSend_tenantId_campaignId_revisionId_idx" ON "CrmCampaignTestSend"("tenantId", "campaignId", "revisionId");

-- CreateIndex
CREATE INDEX "CrmCampaignTestSend_tenantId_revisionId_idx" ON "CrmCampaignTestSend"("tenantId", "revisionId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignTestSend_tenantId_id_key" ON "CrmCampaignTestSend"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignTestSend_tenantId_commandId_key" ON "CrmCampaignTestSend"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmCampaignRecipient_tenantId_campaignId_decision_position_idx" ON "CrmCampaignRecipient"("tenantId", "campaignId", "decision", "position");

-- CreateIndex
CREATE INDEX "CrmCampaignRecipient_tenantId_personId_idx" ON "CrmCampaignRecipient"("tenantId", "personId");

-- CreateIndex
CREATE INDEX "CrmCampaignRecipient_tenantId_subscriptionId_idx" ON "CrmCampaignRecipient"("tenantId", "subscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRecipient_tenantId_id_key" ON "CrmCampaignRecipient"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRecipient_tenantId_campaignId_position_key" ON "CrmCampaignRecipient"("tenantId", "campaignId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignRecipient_tenantId_campaignId_subscriptionId_key" ON "CrmCampaignRecipient"("tenantId", "campaignId", "subscriptionId");

-- CreateIndex
CREATE INDEX "CrmMarketingSinkMessage_tenantId_campaignId_idx" ON "CrmMarketingSinkMessage"("tenantId", "campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkMessage_tenantId_id_key" ON "CrmMarketingSinkMessage"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkMessage_tenantId_deliveryKey_key" ON "CrmMarketingSinkMessage"("tenantId", "deliveryKey");

-- AddForeignKey
ALTER TABLE "CrmCampaignRevision" ADD CONSTRAINT "CrmCampaignRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRevision" ADD CONSTRAINT "CrmCampaignRevision_tenantId_campaignId_fkey" FOREIGN KEY ("tenantId", "campaignId") REFERENCES "CrmCampaign"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRevision" ADD CONSTRAINT "CrmCampaignRevision_tenantId_formId_fkey" FOREIGN KEY ("tenantId", "formId") REFERENCES "CrmIntakeForm"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDecision" ADD CONSTRAINT "CrmCampaignDecision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDecision" ADD CONSTRAINT "CrmCampaignDecision_tenantId_campaignId_fkey" FOREIGN KEY ("tenantId", "campaignId") REFERENCES "CrmCampaign"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignTestSend" ADD CONSTRAINT "CrmCampaignTestSend_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignTestSend" ADD CONSTRAINT "CrmCampaignTestSend_tenantId_campaignId_fkey" FOREIGN KEY ("tenantId", "campaignId") REFERENCES "CrmCampaign"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignTestSend" ADD CONSTRAINT "CrmCampaignTestSend_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmCampaignRevision"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRecipient" ADD CONSTRAINT "CrmCampaignRecipient_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRecipient" ADD CONSTRAINT "CrmCampaignRecipient_tenantId_campaignId_fkey" FOREIGN KEY ("tenantId", "campaignId") REFERENCES "CrmCampaign"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRecipient" ADD CONSTRAINT "CrmCampaignRecipient_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignRecipient" ADD CONSTRAINT "CrmCampaignRecipient_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CrmListSubscription"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMarketingSinkMessage" ADD CONSTRAINT "CrmMarketingSinkMessage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ─────────────────────────────────────────────────────────────────
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_frozen_shape" CHECK (
    ("audienceFrozenAt" IS NULL AND "frozenByUserId" IS NULL AND "audienceHash" IS NULL
        AND "recipientCount" IS NULL AND "eligibleCount" IS NULL AND "outsideSegmentCount" IS NULL)
    OR ("audienceFrozenAt" IS NOT NULL AND "frozenByUserId" IS NOT NULL AND "audienceHash" ~ '^[0-9a-f]{64}$'
        AND "recipientCount" IS NOT NULL AND "recipientCount" >= 0
        AND "eligibleCount" IS NOT NULL AND "eligibleCount" >= 0 AND "eligibleCount" <= "recipientCount"
        AND "outsideSegmentCount" IS NOT NULL AND "outsideSegmentCount" >= 0)
);
-- A draft has no frozen audience; every step after it has one (an archived
-- draft may have none).
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_frozen_by_status" CHECK (
    ("status" = 'DRAFT' AND "audienceFrozenAt" IS NULL)
    OR "status" = 'ARCHIVED'
    OR ("status" NOT IN ('DRAFT', 'ARCHIVED') AND "audienceFrozenAt" IS NOT NULL)
);
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_approval_shape" CHECK (
    "approvedRevisionId" IS NULL OR "approvedRevisionId" = "currentRevisionId"
);

ALTER TABLE "CrmCampaignRevision" ADD CONSTRAINT "CrmCampaignRevision_shape" CHECK (
    "revisionNumber" >= 1
    AND "mergeVersion" = 'crm-campaign-merge/1'
    AND "contentHash" ~ '^[0-9a-f]{64}$'
    AND ("formId" IS NULL) = ("formPageUrl" IS NULL)
    AND ("formPageUrl" IS NULL OR ("formPageUrl" ~ '^https://' AND length("formPageUrl") <= 500))
    AND ("reviewPageUrl" IS NULL OR ("reviewPageUrl" ~ '^https://' AND length("reviewPageUrl") <= 500))
);

ALTER TABLE "CrmCampaignDecision" ADD CONSTRAINT "CrmCampaignDecision_shape" CHECK (
    "decisionNumber" >= 1
    AND "fromStatus" <> "toStatus"
    AND ("decidedByUserId" IS NOT NULL OR "kind" IN ('PAUSE', 'COMPLETE'))
    AND ("decidedByUserId" IS NULL) = ("commandId" IS NULL)
    AND ("commandId" IS NULL) = ("commandFingerprint" IS NULL)
    AND ("contentHash" IS NULL OR "contentHash" ~ '^[0-9a-f]{64}$')
    AND ("audienceHash" IS NULL OR "audienceHash" ~ '^[0-9a-f]{64}$')
);
-- A return, a pause and a cancellation carry a code from a closed list; a
-- pause by a person is BY_PERSON, and one by dispatch names why it stopped.
ALTER TABLE "CrmCampaignDecision" ADD CONSTRAINT "CrmCampaignDecision_code" CHECK (
    ("kind" = 'RETURN' AND "decisionCode" IN ('CONTENT_CHANGES', 'TEST_SEND_PROBLEM', 'OTHER'))
    OR ("kind" = 'PAUSE' AND (
        ("decidedByUserId" IS NOT NULL AND "decisionCode" = 'BY_PERSON')
        OR ("decidedByUserId" IS NULL AND "decisionCode" IN ('DISPATCH_STOPPED', 'PROVIDER_UNAVAILABLE', 'WORKSPACE_HELD', 'FORM_NOT_PUBLISHED'))))
    OR ("kind" = 'CANCEL' AND "decisionCode" IN ('NO_LONGER_NEEDED', 'CONTENT_ERROR', 'AUDIENCE_ERROR', 'OTHER'))
    OR ("kind" NOT IN ('RETURN', 'PAUSE', 'CANCEL') AND "decisionCode" IS NULL)
);

ALTER TABLE "CrmCampaignTestSend" ADD CONSTRAINT "CrmCampaignTestSend_shape" CHECK (
    "language" IN ('bg', 'en') AND "renderedHash" ~ '^[0-9a-f]{64}$'
);

ALTER TABLE "CrmCampaignRecipient" ADD CONSTRAINT "CrmCampaignRecipient_shape" CHECK (
    "position" >= 1
    AND "language" IN ('bg', 'en')
    AND ("decision" IN ('RESTRICTED', 'NO_ADDRESS')) = ("contactHash" IS NULL)
);

ALTER TABLE "CrmMarketingSinkMessage" ADD CONSTRAINT "CrmMarketingSinkMessage_shape" CHECK (
    "language" IN ('bg', 'en')
    AND "deliveryKey" ~ '^[0-9a-f]{64}$'
    AND "renderedHash" ~ '^[0-9a-f]{64}$'
    AND ("contactHash" IS NULL) <> ("testUserId" IS NULL)
);

-- ─── A campaign moves only by its decisions ─────────────────────────────────
-- P09.1's guard, with P09.2's rules added: the segment changes only in DRAFT;
-- a status move is exactly what the newest decision names; the current
-- revision moves only to the newest revision and only before sending, and
-- withdraws any approval; an approval is set only by an APPROVE for the
-- current revision; the audience is frozen once, by a FREEZE, with counts
-- equal to its recipient rows; and a campaign approved, sending, paused or
-- sent stands on an approval of its current revision.
CREATE OR REPLACE FUNCTION crm_campaign_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    list_row record;
    segment_row record;
    last_row record;
    latest_revision text;
    counted record;
    status_moved boolean := false;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_FRESH: a campaign starts DRAFT at version 1';
        END IF;
        IF NEW."currentRevisionId" IS NOT NULL OR NEW."approvedRevisionId" IS NOT NULL OR NEW."audienceFrozenAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_FRESH: a campaign starts with no message and no frozen audience';
        END IF;
        SELECT "status"::text AS status, "purposeKey", "channel"::text AS channel INTO list_row FROM "CrmMarketingList"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."listId";
        IF list_row IS NULL OR list_row.status <> 'ACTIVE' OR list_row."purposeKey" <> NEW."purposeKey" OR list_row.channel <> NEW."channel"::text THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_LIST: a campaign is for an active list, with its purpose and channel';
        END IF;
    ELSE
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."listId" IS DISTINCT FROM OLD."listId"
           OR NEW."purposeKey" IS DISTINCT FROM OLD."purposeKey" OR NEW."channel" IS DISTINCT FROM OLD."channel"
           OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_FROZEN: a campaign''s list, purpose, channel and creation are never changed';
        END IF;
        IF OLD."status" = 'ARCHIVED' THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_ARCHIVED: an archived campaign is final';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_VERSION: every change moves the version by one';
        END IF;
        IF NEW."segmentId" IS DISTINCT FROM OLD."segmentId" AND OLD."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_SEGMENT_FROZEN: a campaign''s segment changes only while it is a draft';
        END IF;

        IF NEW."status" IS DISTINCT FROM OLD."status" THEN
            status_moved := true;
            SELECT "kind"::text AS kind, "fromStatus"::text AS from_status, "toStatus"::text AS to_status,
                   "revisionId", "audienceHash"
              INTO last_row
              FROM "CrmCampaignDecision"
             WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."id"
             ORDER BY "decisionNumber" DESC LIMIT 1;
            IF NOT FOUND OR last_row.from_status <> OLD."status"::text OR last_row.to_status <> NEW."status"::text THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_REQUIRED: a campaign''s status moves only as its newest decision names';
            END IF;
        END IF;

        IF NEW."currentRevisionId" IS DISTINCT FROM OLD."currentRevisionId" THEN
            IF OLD."status" NOT IN ('DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED') THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_CONTENT_LOCKED: a campaign''s message is not changed once sending has started';
            END IF;
            SELECT "id" INTO latest_revision FROM "CrmCampaignRevision"
             WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."id"
             ORDER BY "revisionNumber" DESC LIMIT 1;
            IF NEW."currentRevisionId" IS DISTINCT FROM latest_revision THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_REVISION_NOT_NEWEST: a campaign''s current revision is its newest';
            END IF;
            IF NEW."approvedRevisionId" IS NOT NULL THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_APPROVAL_WITHDRAWN: a new revision withdraws the approval';
            END IF;
        END IF;

        IF NEW."approvedRevisionId" IS DISTINCT FROM OLD."approvedRevisionId" THEN
            IF NEW."approvedRevisionId" IS NOT NULL THEN
                IF NOT status_moved OR OLD."status" <> 'PENDING_APPROVAL' OR NEW."status" <> 'APPROVED' THEN
                    RAISE EXCEPTION 'CRM_CAMPAIGN_APPROVAL: an approval is set only by an APPROVE of the current revision';
                END IF;
                IF last_row.kind <> 'APPROVE' OR last_row."revisionId" IS DISTINCT FROM NEW."approvedRevisionId" THEN
                    RAISE EXCEPTION 'CRM_CAMPAIGN_APPROVAL: an approval is set only by an APPROVE of the current revision';
                END IF;
            ELSIF NEW."currentRevisionId" IS NOT DISTINCT FROM OLD."currentRevisionId" THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_APPROVAL: an approval is withdrawn only by a new revision';
            END IF;
        END IF;

        IF OLD."audienceFrozenAt" IS NOT NULL THEN
            IF NEW."audienceFrozenAt" IS DISTINCT FROM OLD."audienceFrozenAt" OR NEW."frozenByUserId" IS DISTINCT FROM OLD."frozenByUserId"
               OR NEW."audienceHash" IS DISTINCT FROM OLD."audienceHash" OR NEW."recipientCount" IS DISTINCT FROM OLD."recipientCount"
               OR NEW."eligibleCount" IS DISTINCT FROM OLD."eligibleCount" OR NEW."outsideSegmentCount" IS DISTINCT FROM OLD."outsideSegmentCount" THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_AUDIENCE_FROZEN: a frozen audience is never changed';
            END IF;
        ELSIF NEW."audienceFrozenAt" IS NOT NULL THEN
            IF NOT status_moved OR OLD."status" <> 'DRAFT' OR NEW."status" <> 'READY' THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_FREEZE: an audience is frozen only by a FREEZE, with its hash';
            END IF;
            IF last_row.kind <> 'FREEZE' OR last_row."audienceHash" IS DISTINCT FROM NEW."audienceHash" THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_FREEZE: an audience is frozen only by a FREEZE, with its hash';
            END IF;
            SELECT count(*) AS total, count(*) FILTER (WHERE "decision" = 'ELIGIBLE') AS eligible
              INTO counted
              FROM "CrmCampaignRecipient" WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."id";
            IF counted.total <> NEW."recipientCount" OR counted.eligible <> NEW."eligibleCount" THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_AUDIENCE_COUNTS: a frozen audience''s counts are its recipient rows';
            END IF;
        END IF;

        IF NEW."status" IN ('APPROVED', 'SENDING', 'PAUSED', 'SENT')
           AND (NEW."approvedRevisionId" IS NULL OR NEW."approvedRevisionId" IS DISTINCT FROM NEW."currentRevisionId") THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_NOT_APPROVED: a campaign is approved, sent or paused only on an approval of its current revision';
        END IF;
    END IF;
    IF NEW."segmentId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."segmentId" IS DISTINCT FROM OLD."segmentId") THEN
        SELECT "listId", "status"::text AS status INTO segment_row FROM "CrmSegment"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."segmentId";
        IF segment_row IS NULL OR segment_row."listId" <> NEW."listId" OR segment_row.status <> 'ACTIVE' THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_SEGMENT: a campaign''s segment is an active segment of its list';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- ─── A revision is written once, while the message may change ───────────────
CREATE OR REPLACE FUNCTION crm_campaign_revision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    campaign_status text;
    last_number integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'revisionSubjectBg' - 'revisionSubjectEn' - 'revisionBodyBg' - 'revisionBodyEn')
           IS DISTINCT FROM (to_jsonb(OLD) - 'revisionSubjectBg' - 'revisionSubjectEn' - 'revisionBodyBg' - 'revisionBodyEn')
           OR (NEW."revisionSubjectBg" IS DISTINCT FROM OLD."revisionSubjectBg"
               AND NOT (OLD."revisionSubjectBg" ~ '^v[12]:' AND NEW."revisionSubjectBg" ~ '^v2:'))
           OR (NEW."revisionSubjectEn" IS DISTINCT FROM OLD."revisionSubjectEn"
               AND NOT (OLD."revisionSubjectEn" ~ '^v[12]:' AND NEW."revisionSubjectEn" ~ '^v2:'))
           OR (NEW."revisionBodyBg" IS DISTINCT FROM OLD."revisionBodyBg"
               AND NOT (OLD."revisionBodyBg" ~ '^v[12]:' AND NEW."revisionBodyBg" ~ '^v2:'))
           OR (NEW."revisionBodyEn" IS DISTINCT FROM OLD."revisionBodyEn"
               AND NOT (OLD."revisionBodyEn" ~ '^v[12]:' AND NEW."revisionBodyEn" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_REVISION_WRITTEN_ONCE: a campaign revision is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "status"::text INTO campaign_status FROM "CrmCampaign"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
    IF campaign_status IS NULL OR campaign_status NOT IN ('DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED') THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_CONTENT_LOCKED: a campaign''s message is not changed once sending has started';
    END IF;
    SELECT max("revisionNumber") INTO last_number FROM "CrmCampaignRevision"
     WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."campaignId";
    IF NEW."revisionNumber" <> COALESCE(last_number, 0) + 1 THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_REVISION_ORDER: revisions are numbered 1, 2, 3… per campaign';
    END IF;
    IF NEW."formId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "CrmIntakeForm" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."formId" AND "status" = 'PUBLISHED'
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_FORM_NOT_PUBLISHED: a campaign links only a published form';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_campaign_revision_guard ON "CrmCampaignRevision";
CREATE TRIGGER crm_campaign_revision_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaignRevision"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_revision_guard();

-- ─── A decision follows the campaign's last applied step ────────────────────
-- Each kind moves between the statuses listed; a decision names the current
-- revision and its hash where it is about the message, and the frozen
-- audience's hash where it is about the audience; a submission needs an
-- eligible audience and a test send of the current revision in each language;
-- an approval is never given by the revision's author, the audience's freezer
-- or the submitter; a linked form must still be published.
CREATE OR REPLACE FUNCTION crm_campaign_decision_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    c record;
    rev record;
    last_number integer;
    last_to text;
    submitter text;
    step text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_WRITTEN_ONCE: a campaign decision is never changed';
    END IF;
    SELECT "status"::text AS status, "currentRevisionId", "approvedRevisionId", "audienceHash", "eligibleCount", "frozenByUserId"
      INTO c FROM "CrmCampaign" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_STATE: no such campaign';
    END IF;
    IF c.status <> NEW."fromStatus"::text THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_STATE: the campaign is %, not %', c.status, NEW."fromStatus";
    END IF;
    SELECT "decisionNumber", "toStatus"::text INTO last_number, last_to
      FROM "CrmCampaignDecision"
     WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."campaignId"
     ORDER BY "decisionNumber" DESC LIMIT 1;
    IF NEW."decisionNumber" IS DISTINCT FROM COALESCE(last_number, 0) + 1
       OR (last_number IS NOT NULL AND last_to IS DISTINCT FROM c.status) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_ORDER: a decision follows the campaign''s last applied step';
    END IF;

    step := NEW."kind"::text || ':' || NEW."fromStatus"::text || '>' || NEW."toStatus"::text;
    IF step NOT IN (
        'FREEZE:DRAFT>READY',
        'REVISE:PENDING_APPROVAL>READY', 'REVISE:APPROVED>READY',
        'SUBMIT:READY>PENDING_APPROVAL',
        'WITHDRAW:PENDING_APPROVAL>READY',
        'APPROVE:PENDING_APPROVAL>APPROVED',
        'RETURN:PENDING_APPROVAL>READY',
        'START:APPROVED>SENDING',
        'PAUSE:SENDING>PAUSED',
        'RESUME:PAUSED>SENDING',
        'CANCEL:PENDING_APPROVAL>CANCELLED', 'CANCEL:APPROVED>CANCELLED', 'CANCEL:SENDING>CANCELLED', 'CANCEL:PAUSED>CANCELLED',
        'COMPLETE:SENDING>SENT',
        'ARCHIVE:DRAFT>ARCHIVED', 'ARCHIVE:READY>ARCHIVED', 'ARCHIVE:SENT>ARCHIVED', 'ARCHIVE:CANCELLED>ARCHIVED'
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_STEP: % is not a campaign step', step;
    END IF;

    IF NEW."kind" = 'REVISE' THEN
        SELECT "id", "contentHash" INTO rev FROM "CrmCampaignRevision"
         WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."campaignId"
         ORDER BY "revisionNumber" DESC LIMIT 1;
        IF NOT FOUND OR NEW."revisionId" IS DISTINCT FROM rev."id" OR NEW."revisionId" IS NOT DISTINCT FROM c."currentRevisionId"
           OR NEW."contentHash" IS DISTINCT FROM rev."contentHash" THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_REVISION: a revision step names the new revision and its hash';
        END IF;
    ELSIF NEW."kind" IN ('SUBMIT', 'APPROVE', 'RETURN', 'START', 'RESUME') THEN
        SELECT "id", "contentHash", "authorUserId" INTO rev FROM "CrmCampaignRevision"
         WHERE "tenantId" = NEW."tenantId" AND "id" = c."currentRevisionId";
        IF NOT FOUND OR NEW."revisionId" IS DISTINCT FROM rev."id" OR NEW."contentHash" IS DISTINCT FROM rev."contentHash" THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_REVISION: a decision names the campaign''s current revision and its hash';
        END IF;
        IF NEW."audienceHash" IS DISTINCT FROM c."audienceHash" THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_AUDIENCE: a decision names the frozen audience''s hash';
        END IF;
        IF EXISTS (
            SELECT 1 FROM "CrmCampaignRevision" r
              JOIN "CrmIntakeForm" f ON f."tenantId" = r."tenantId" AND f."id" = r."formId"
             WHERE r."tenantId" = NEW."tenantId" AND r."id" = rev."id" AND f."status" <> 'PUBLISHED'
        ) THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_FORM_NOT_PUBLISHED: the form the message links is no longer published';
        END IF;
    ELSIF NEW."revisionId" IS NOT NULL AND NEW."revisionId" IS DISTINCT FROM c."currentRevisionId" THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DECISION_REVISION: a decision names the campaign''s current revision';
    END IF;

    IF NEW."kind" = 'FREEZE' AND NEW."audienceHash" IS NULL THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_FREEZE: a freeze names the audience''s hash';
    END IF;
    IF NEW."kind" = 'SUBMIT' THEN
        IF COALESCE(c."eligibleCount", 0) < 1 THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_AUDIENCE_EMPTY: a campaign with nobody eligible is not submitted';
        END IF;
        IF (SELECT count(DISTINCT "language") FROM "CrmCampaignTestSend"
             WHERE "tenantId" = NEW."tenantId" AND "revisionId" = rev."id") < 2 THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_TEST_SEND_REQUIRED: a campaign is submitted after a test send of each language';
        END IF;
    END IF;
    IF NEW."kind" = 'APPROVE' THEN
        SELECT "decidedByUserId" INTO submitter FROM "CrmCampaignDecision"
         WHERE "tenantId" = NEW."tenantId" AND "campaignId" = NEW."campaignId" AND "kind" = 'SUBMIT'
         ORDER BY "decisionNumber" DESC LIMIT 1;
        IF NEW."decidedByUserId" IS NOT DISTINCT FROM rev."authorUserId"
           OR NEW."decidedByUserId" IS NOT DISTINCT FROM c."frozenByUserId"
           OR NEW."decidedByUserId" IS NOT DISTINCT FROM submitter THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_SELF_APPROVAL: a campaign is never approved by whoever wrote, froze or submitted it';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_campaign_decision_guard ON "CrmCampaignDecision";
CREATE TRIGGER crm_campaign_decision_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaignDecision"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_decision_guard();

-- ─── A test send is of the campaign's own revision, before sending ──────────
CREATE OR REPLACE FUNCTION crm_campaign_test_send_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    campaign_status text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_TEST_SEND_WRITTEN_ONCE: a test send is never changed';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "CrmCampaignRevision"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId" AND "campaignId" = NEW."campaignId"
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_TEST_SEND_REVISION: a test send is of the campaign''s own revision';
    END IF;
    SELECT "status"::text INTO campaign_status FROM "CrmCampaign"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
    IF campaign_status IS NULL OR campaign_status NOT IN ('DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED') THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_CONTENT_LOCKED: a test send is made before sending starts';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_campaign_test_send_guard ON "CrmCampaignTestSend";
CREATE TRIGGER crm_campaign_test_send_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaignTestSend"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_test_send_guard();

-- ─── A recipient is written once, by the freeze ─────────────────────────────
CREATE OR REPLACE FUNCTION crm_campaign_recipient_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    c record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_RECIPIENT_WRITTEN_ONCE: a frozen recipient is never changed';
    END IF;
    SELECT "status"::text AS status, "audienceFrozenAt", "listId" INTO c FROM "CrmCampaign"
     WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
    IF NOT FOUND OR c.status <> 'DRAFT' OR c."audienceFrozenAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_AUDIENCE_FROZEN: recipients are written once, while a draft is frozen';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "CrmListSubscription"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."subscriptionId"
           AND "listId" = c."listId" AND "personId" = NEW."personId"
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_RECIPIENT_SUBSCRIPTION: a recipient is a subscription of the campaign''s list, for its person';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_campaign_recipient_guard ON "CrmCampaignRecipient";
CREATE TRIGGER crm_campaign_recipient_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaignRecipient"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_recipient_guard();

-- ─── The sink keeps what it accepted ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION crm_marketing_sink_message_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_SINK_MESSAGE_WRITTEN_ONCE: a message the sink accepted is never changed';
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_sink_message_guard ON "CrmMarketingSinkMessage";
CREATE TRIGGER crm_marketing_sink_message_guard
    BEFORE UPDATE ON "CrmMarketingSinkMessage"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_sink_message_guard();

-- ─── Grants ─────────────────────────────────────────────────────────────────
-- A revision is updated only by a key rotation's re-wrap; the rest are
-- written once. Nothing here is deleted by `app_user`.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmCampaignRevision" TO app_user;
        GRANT SELECT, INSERT ON "CrmCampaignDecision", "CrmCampaignTestSend", "CrmCampaignRecipient", "CrmMarketingSinkMessage" TO app_user;
        REVOKE UPDATE ON "CrmCampaignDecision", "CrmCampaignTestSend", "CrmCampaignRecipient", "CrmMarketingSinkMessage" FROM app_user;
        REVOKE DELETE ON "CrmCampaignRevision", "CrmCampaignDecision", "CrmCampaignTestSend", "CrmCampaignRecipient", "CrmMarketingSinkMessage" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmCampaignRevision', 'CrmCampaignDecision', 'CrmCampaignTestSend', 'CrmCampaignRecipient', 'CrmMarketingSinkMessage'] LOOP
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
