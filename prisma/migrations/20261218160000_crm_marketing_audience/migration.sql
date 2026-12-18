-- Inflect Business P09.1: the audiences a marketer prepares campaigns for.
--
-- A LIST sends one consent purpose's messages on one channel (e-mail only in
-- this release). A SUBSCRIPTION puts a person on a list and records the
-- contact basis on record when it was made. Being on a list is not consent:
-- whether a person may be sent to is decided when it is asked, from the latest
-- consent fact for the list's purpose and the latest SUPPRESSION of the
-- address, and anything not known is excluded. A SEGMENT narrows a list by
-- saved rules, and a CAMPAIGN names a list and optionally one of its
-- segments. Nothing here sends anything.
--
-- A suppression is the operator's stop on an address, separate from the
-- person's own withdrawal. Its facts are written once, timed by the database's
-- own clock so that a fact learnt later outranks one learnt earlier, and a
-- lift names the latest suppression of its address, by a person.

-- CreateEnum
CREATE TYPE "CrmMarketingRecordStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CrmSubscriptionStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- CreateEnum
CREATE TYPE "CrmSubscriptionSource" AS ENUM ('MANUAL', 'CONSENT');

-- CreateEnum
CREATE TYPE "CrmSuppressionKind" AS ENUM ('SUPPRESSED', 'LIFTED');

-- CreateEnum
CREATE TYPE "CrmSuppressionSource" AS ENUM ('MANUAL', 'DELIVERY_EVENT');

-- CreateEnum
CREATE TYPE "CrmCampaignStatus" AS ENUM ('DRAFT', 'ARCHIVED');

-- CreateTable
CREATE TABLE "CrmMarketingList" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "listLabel" TEXT NOT NULL,
    "listLabelKey" TEXT NOT NULL,
    "purposeKey" TEXT NOT NULL,
    "channel" "CrmContactChannel" NOT NULL,
    "defaultLanguage" TEXT NOT NULL,
    "status" "CrmMarketingRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMarketingList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmListSubscription" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "contactHash" TEXT,
    "language" TEXT NOT NULL,
    "status" "CrmSubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "CrmSubscriptionSource" NOT NULL,
    "consentEventId" TEXT,
    "consentAt" TIMESTAMP(3),
    "policyVersion" TEXT,
    "labelHash" TEXT,
    "subscribedByUserId" TEXT NOT NULL,
    "subscribedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "removedByUserId" TEXT,

    CONSTRAINT "CrmListSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmSegment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "segmentLabel" TEXT NOT NULL,
    "rulesJson" JSONB NOT NULL,
    "status" "CrmMarketingRecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmSuppression" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channel" "CrmContactChannel" NOT NULL,
    "contactHash" TEXT NOT NULL,
    "addressHint" TEXT NOT NULL,
    "kind" "CrmSuppressionKind" NOT NULL,
    "source" "CrmSuppressionSource" NOT NULL,
    "suppressionCode" TEXT NOT NULL,
    "liftsId" TEXT,
    "recordedByUserId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaign" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignLabel" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "segmentId" TEXT,
    "purposeKey" TEXT NOT NULL,
    "channel" "CrmContactChannel" NOT NULL,
    "status" "CrmCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMarketingList_tenantId_status_updatedAt_idx" ON "CrmMarketingList"("tenantId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmMarketingList_tenantId_purposeKey_idx" ON "CrmMarketingList"("tenantId", "purposeKey");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingList_tenantId_id_key" ON "CrmMarketingList"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmListSubscription_tenantId_listId_status_subscribedAt_idx" ON "CrmListSubscription"("tenantId", "listId", "status", "subscribedAt");

-- CreateIndex
CREATE INDEX "CrmListSubscription_tenantId_personId_idx" ON "CrmListSubscription"("tenantId", "personId");

-- CreateIndex
CREATE INDEX "CrmListSubscription_tenantId_consentEventId_idx" ON "CrmListSubscription"("tenantId", "consentEventId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmListSubscription_tenantId_id_key" ON "CrmListSubscription"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmSegment_tenantId_listId_status_idx" ON "CrmSegment"("tenantId", "listId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSegment_tenantId_id_key" ON "CrmSegment"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmSuppression_tenantId_channel_contactHash_occurredAt_idx" ON "CrmSuppression"("tenantId", "channel", "contactHash", "occurredAt");

-- CreateIndex
CREATE INDEX "CrmSuppression_tenantId_occurredAt_idx" ON "CrmSuppression"("tenantId", "occurredAt");

-- CreateIndex
CREATE INDEX "CrmSuppression_tenantId_liftsId_idx" ON "CrmSuppression"("tenantId", "liftsId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmSuppression_tenantId_id_key" ON "CrmSuppression"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmCampaign_tenantId_status_updatedAt_idx" ON "CrmCampaign"("tenantId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "CrmCampaign_tenantId_listId_idx" ON "CrmCampaign"("tenantId", "listId");

-- CreateIndex
CREATE INDEX "CrmCampaign_tenantId_segmentId_idx" ON "CrmCampaign"("tenantId", "segmentId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaign_tenantId_id_key" ON "CrmCampaign"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CrmMarketingList" ADD CONSTRAINT "CrmMarketingList_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmListSubscription" ADD CONSTRAINT "CrmListSubscription_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmListSubscription" ADD CONSTRAINT "CrmListSubscription_tenantId_listId_fkey" FOREIGN KEY ("tenantId", "listId") REFERENCES "CrmMarketingList"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmListSubscription" ADD CONSTRAINT "CrmListSubscription_tenantId_personId_fkey" FOREIGN KEY ("tenantId", "personId") REFERENCES "CrmPerson"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmListSubscription" ADD CONSTRAINT "CrmListSubscription_tenantId_consentEventId_fkey" FOREIGN KEY ("tenantId", "consentEventId") REFERENCES "CrmConsentEvent"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSegment" ADD CONSTRAINT "CrmSegment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSegment" ADD CONSTRAINT "CrmSegment_tenantId_listId_fkey" FOREIGN KEY ("tenantId", "listId") REFERENCES "CrmMarketingList"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSuppression" ADD CONSTRAINT "CrmSuppression_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmSuppression" ADD CONSTRAINT "CrmSuppression_tenantId_liftsId_fkey" FOREIGN KEY ("tenantId", "liftsId") REFERENCES "CrmSuppression"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_tenantId_listId_fkey" FOREIGN KEY ("tenantId", "listId") REFERENCES "CrmMarketingList"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_tenantId_segmentId_fkey" FOREIGN KEY ("tenantId", "segmentId") REFERENCES "CrmSegment"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- One ACTIVE subscription per list and person; a removed one stays as history.
CREATE UNIQUE INDEX "CrmListSubscription_active_key" ON "CrmListSubscription"("tenantId", "listId", "personId") WHERE "status" = 'ACTIVE';

-- ─── Shape ──────────────────────────────────────────────────────────────────
ALTER TABLE "CrmMarketingList" ADD CONSTRAINT "CrmMarketingList_shape"
    CHECK (
        char_length("listLabel") BETWEEN 1 AND 120
        AND char_length("listLabelKey") BETWEEN 1 AND 120
        AND "purposeKey" ~ '^[a-z][a-z0-9_]{1,39}$'
        AND "channel" = 'EMAIL'
        AND "defaultLanguage" IN ('bg', 'en')
        AND "version" >= 1
    );

-- The basis is the grant, its time, its form version and its words' hash,
-- all four or none; a subscription made from consent names its grant; a
-- removal is stamped with when and by whom.
ALTER TABLE "CrmListSubscription" ADD CONSTRAINT "CrmListSubscription_shape"
    CHECK (
        "language" IN ('bg', 'en')
        AND ("consentEventId" IS NULL) = ("consentAt" IS NULL)
        AND ("consentEventId" IS NULL) = ("policyVersion" IS NULL)
        AND ("consentEventId" IS NULL) = ("labelHash" IS NULL)
        AND ("labelHash" IS NULL OR "labelHash" ~ '^[0-9a-f]{64}$')
        AND ("policyVersion" IS NULL OR char_length("policyVersion") BETWEEN 1 AND 80)
        AND ("source" <> 'CONSENT' OR "consentEventId" IS NOT NULL)
        AND ("contactHash" IS NULL OR char_length("contactHash") BETWEEN 1 AND 128)
        AND ("status" = 'REMOVED') = ("removedAt" IS NOT NULL)
        AND ("removedAt" IS NULL) = ("removedByUserId" IS NULL)
    );

ALTER TABLE "CrmSegment" ADD CONSTRAINT "CrmSegment_shape"
    CHECK (
        char_length("segmentLabel") BETWEEN 1 AND 120
        AND jsonb_typeof("rulesJson") = 'object'
        AND "version" >= 1
    );

-- A suppression names no lift; a lift names the suppression it lifts and is a
-- person's, never a delivery event's (so never an import's either). Codes,
-- never prose.
ALTER TABLE "CrmSuppression" ADD CONSTRAINT "CrmSuppression_shape"
    CHECK (
        char_length("contactHash") BETWEEN 1 AND 128
        AND char_length("addressHint") BETWEEN 1 AND 120
        AND "suppressionCode" ~ '^[A-Z][A-Z_]{1,39}$'
        AND ("kind" = 'SUPPRESSED') = ("liftsId" IS NULL)
        AND ("kind" <> 'LIFTED' OR ("source" = 'MANUAL' AND "recordedByUserId" IS NOT NULL))
        AND ("source" <> 'MANUAL' OR "recordedByUserId" IS NOT NULL)
    );

ALTER TABLE "CrmCampaign" ADD CONSTRAINT "CrmCampaign_shape"
    CHECK (
        char_length("campaignLabel") BETWEEN 1 AND 120
        AND "purposeKey" ~ '^[a-z][a-z0-9_]{1,39}$'
        AND "channel" = 'EMAIL'
        AND "version" >= 1
    );

-- ─── A list keeps its purpose and channel ───────────────────────────────────
CREATE OR REPLACE FUNCTION crm_marketing_list_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'ACTIVE' THEN
            RAISE EXCEPTION 'CRM_MARKETING_LIST_FRESH: a list starts ACTIVE at version 1';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."purposeKey" IS DISTINCT FROM OLD."purposeKey"
       OR NEW."channel" IS DISTINCT FROM OLD."channel" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_MARKETING_LIST_FROZEN: a list''s purpose, channel and creation are never changed';
    END IF;
    IF OLD."status" = 'ARCHIVED' THEN
        RAISE EXCEPTION 'CRM_MARKETING_LIST_ARCHIVED: an archived list is final';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MARKETING_LIST_VERSION: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_list_guard ON "CrmMarketingList";
CREATE TRIGGER crm_marketing_list_guard
    BEFORE INSERT OR UPDATE ON "CrmMarketingList"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_list_guard();

-- ─── A subscription only ever becomes REMOVED ──────────────────────────────
-- Written ACTIVE on an ACTIVE list. Afterwards it moves once, to REMOVED, with
-- when and by whom; its person, basis and language never change.
CREATE OR REPLACE FUNCTION crm_list_subscription_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    list_status text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'ACTIVE' OR NEW."removedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_LIST_SUBSCRIPTION_FRESH: a subscription starts ACTIVE';
        END IF;
        SELECT "status"::text INTO list_status FROM "CrmMarketingList"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."listId";
        IF list_status IS DISTINCT FROM 'ACTIVE' THEN
            RAISE EXCEPTION 'CRM_MARKETING_LIST_ARCHIVED: nobody is added to an archived list';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'status' - 'removedAt' - 'removedByUserId') <> (to_jsonb(OLD) - 'status' - 'removedAt' - 'removedByUserId') THEN
        RAISE EXCEPTION 'CRM_LIST_SUBSCRIPTION_FROZEN: a subscription only becomes removed';
    END IF;
    IF OLD."status" <> 'ACTIVE' OR NEW."status" <> 'REMOVED' THEN
        RAISE EXCEPTION 'CRM_LIST_SUBSCRIPTION_FROZEN: a subscription moves once, from ACTIVE to REMOVED';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_list_subscription_guard ON "CrmListSubscription";
CREATE TRIGGER crm_list_subscription_guard
    BEFORE INSERT OR UPDATE ON "CrmListSubscription"
    FOR EACH ROW EXECUTE FUNCTION crm_list_subscription_guard();

-- ─── A segment keeps its list ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION crm_segment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'ACTIVE' THEN
            RAISE EXCEPTION 'CRM_SEGMENT_FRESH: a segment starts ACTIVE at version 1';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."listId" IS DISTINCT FROM OLD."listId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'CRM_SEGMENT_FROZEN: a segment''s list and creation are never changed';
    END IF;
    IF OLD."status" = 'ARCHIVED' THEN
        RAISE EXCEPTION 'CRM_SEGMENT_ARCHIVED: an archived segment is final';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_SEGMENT_VERSION: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_segment_guard ON "CrmSegment";
CREATE TRIGGER crm_segment_guard
    BEFORE INSERT OR UPDATE ON "CrmSegment"
    FOR EACH ROW EXECUTE FUNCTION crm_segment_guard();

-- ─── A suppression fact is written once, on the database's clock ───────────
-- The time is the database's, whatever the writer sent. A lift names the
-- latest fact for its address, which must be a suppression, and is later than
-- it. Nothing is ever updated.
CREATE OR REPLACE FUNCTION crm_suppression_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    lifted record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_SUPPRESSION_FROZEN: a suppression fact is written once';
    END IF;
    NEW."occurredAt" := clock_timestamp() AT TIME ZONE 'UTC';
    IF NEW."kind" = 'LIFTED' THEN
        SELECT "id", "channel", "contactHash", "kind"::text AS kind, "occurredAt" INTO lifted FROM "CrmSuppression"
            WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."liftsId";
        IF lifted IS NULL OR lifted.kind <> 'SUPPRESSED' OR lifted."channel" <> NEW."channel" OR lifted."contactHash" <> NEW."contactHash" THEN
            RAISE EXCEPTION 'CRM_SUPPRESSION_LIFT: a lift names a suppression of the same address';
        END IF;
        IF EXISTS (
            SELECT 1 FROM "CrmSuppression"
            WHERE "tenantId" = NEW."tenantId" AND "channel" = NEW."channel" AND "contactHash" = NEW."contactHash"
              AND "id" <> lifted."id" AND "occurredAt" >= lifted."occurredAt"
        ) THEN
            RAISE EXCEPTION 'CRM_SUPPRESSION_LIFT_STALE: a lift names the latest fact for its address';
        END IF;
        IF NEW."occurredAt" <= lifted."occurredAt" THEN
            RAISE EXCEPTION 'CRM_SUPPRESSION_LIFT_STALE: a lift is later than the suppression it lifts';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_suppression_guard ON "CrmSuppression";
CREATE TRIGGER crm_suppression_guard
    BEFORE INSERT OR UPDATE ON "CrmSuppression"
    FOR EACH ROW EXECUTE FUNCTION crm_suppression_guard();

-- ─── A campaign keeps its list, purpose and channel ────────────────────────
-- Written DRAFT on an ACTIVE list, with the list's purpose and channel; its
-- segment, when named, is an ACTIVE segment of that list.
CREATE OR REPLACE FUNCTION crm_campaign_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    list_row record;
    segment_row record;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_FRESH: a campaign starts DRAFT at version 1';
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
DROP TRIGGER IF EXISTS crm_campaign_guard ON "CrmCampaign";
CREATE TRIGGER crm_campaign_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaign"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmMarketingList", "CrmListSubscription", "CrmSegment", "CrmSuppression", "CrmCampaign" TO app_user;
        REVOKE DELETE ON "CrmMarketingList", "CrmListSubscription", "CrmSegment", "CrmSuppression", "CrmCampaign" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmMarketingList', 'CrmListSubscription', 'CrmSegment', 'CrmSuppression', 'CrmCampaign'] LOOP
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
