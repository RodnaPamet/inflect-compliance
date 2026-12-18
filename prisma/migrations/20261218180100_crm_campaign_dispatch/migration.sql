-- Inflect Business P09.2a2: campaign dispatch.
--
-- A started campaign is sent a batch at a time by the `crm-campaign-dispatch`
-- job. Each eligible recipient is checked again when claimed, and a claimed
-- delivery is on record (SUBMITTING) before the simulated sink is asked,
-- under a key unique per recipient and revision. The sink keeps its own
-- record of every opt-out CRM told it of and refuses a message to an address
-- that record stops; CRM reads that record back before each batch, records
-- again a stop it lost, and holds every campaign when it finds it knows less
-- than the sink (a restore), until a person releases the hold.

-- CreateTable
CREATE TABLE "CrmMarketingSinkEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "kind" "CrmMarketingSinkEntryKind" NOT NULL,
    "originKind" TEXT NOT NULL,
    "originFactId" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "purposeKey" TEXT,
    "originCode" TEXT,
    "addressHint" TEXT,
    "originOccurredAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMarketingSinkEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMarketingSinkAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "headSequence" INTEGER NOT NULL DEFAULT 0,
    "ackedSequence" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMarketingSinkAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaignDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "deliveryKey" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "contactHash" TEXT NOT NULL,
    "status" "CrmCampaignDeliveryStatus" NOT NULL,
    "outcomeCode" TEXT,
    "sinkMessageId" TEXT,
    "reconciled" BOOLEAN NOT NULL DEFAULT false,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "CrmCampaignDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMarketingDispatchState" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "feedCursor" INTEGER NOT NULL DEFAULT 0,
    "lastSyncedAt" TIMESTAMP(3),
    "holdCode" TEXT,
    "heldAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "releasedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMarketingDispatchState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMarketingSinkEntry_tenantId_contactHash_originOccurredAt_idx" ON "CrmMarketingSinkEntry"("tenantId", "contactHash", "originOccurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkEntry_tenantId_id_key" ON "CrmMarketingSinkEntry"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkEntry_tenantId_sequence_key" ON "CrmMarketingSinkEntry"("tenantId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkEntry_tenantId_originKind_originFactId_key" ON "CrmMarketingSinkEntry"("tenantId", "originKind", "originFactId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkAccount_tenantId_key" ON "CrmMarketingSinkAccount"("tenantId");

-- CreateIndex
CREATE INDEX "CrmCampaignDelivery_tenantId_campaignId_status_idx" ON "CrmCampaignDelivery"("tenantId", "campaignId", "status");

-- CreateIndex
CREATE INDEX "CrmCampaignDelivery_tenantId_revisionId_idx" ON "CrmCampaignDelivery"("tenantId", "revisionId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDelivery_tenantId_id_key" ON "CrmCampaignDelivery"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDelivery_tenantId_recipientId_key" ON "CrmCampaignDelivery"("tenantId", "recipientId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDelivery_tenantId_deliveryKey_key" ON "CrmCampaignDelivery"("tenantId", "deliveryKey");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingDispatchState_tenantId_key" ON "CrmMarketingDispatchState"("tenantId");

-- AddForeignKey
ALTER TABLE "CrmMarketingSinkEntry" ADD CONSTRAINT "CrmMarketingSinkEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMarketingSinkAccount" ADD CONSTRAINT "CrmMarketingSinkAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDelivery" ADD CONSTRAINT "CrmCampaignDelivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDelivery" ADD CONSTRAINT "CrmCampaignDelivery_tenantId_campaignId_fkey" FOREIGN KEY ("tenantId", "campaignId") REFERENCES "CrmCampaign"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDelivery" ADD CONSTRAINT "CrmCampaignDelivery_tenantId_recipientId_fkey" FOREIGN KEY ("tenantId", "recipientId") REFERENCES "CrmCampaignRecipient"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDelivery" ADD CONSTRAINT "CrmCampaignDelivery_tenantId_revisionId_fkey" FOREIGN KEY ("tenantId", "revisionId") REFERENCES "CrmCampaignRevision"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMarketingDispatchState" ADD CONSTRAINT "CrmMarketingDispatchState_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ─────────────────────────────────────────────────────────────────
-- A sink entry pairs its kind with where it came from: a suppression fact is
-- a stop or a lift, a consent fact a withdrawal or a grant. A stop carries its
-- code, and a suppression its address hint, so a lost stop reads as it did.
ALTER TABLE "CrmMarketingSinkEntry" ADD CONSTRAINT "CrmMarketingSinkEntry_shape" CHECK (
    "sequence" >= 1
    AND char_length("originFactId") BETWEEN 1 AND 64
    AND char_length("contactHash") BETWEEN 1 AND 128
    AND (
        ("originKind" = 'CrmSuppression' AND "kind" IN ('SUPPRESSED', 'UNSUPPRESSED') AND "purposeKey" IS NULL)
        OR ("originKind" = 'CrmConsentEvent' AND "kind" IN ('WITHDRAWN', 'GRANTED') AND "purposeKey" ~ '^([a-z][a-z0-9_]{1,39}|\*)$')
    )
    AND ("kind" <> 'GRANTED' OR "purposeKey" <> '*')
    AND (("kind" IN ('SUPPRESSED', 'WITHDRAWN')) = ("originCode" IS NOT NULL))
    AND ("originCode" IS NULL OR "originCode" ~ '^[A-Z][A-Z_]{1,39}$')
    AND (("kind" = 'SUPPRESSED') = ("addressHint" IS NOT NULL))
    AND ("addressHint" IS NULL OR char_length("addressHint") BETWEEN 1 AND 120)
);

ALTER TABLE "CrmMarketingSinkAccount" ADD CONSTRAINT "CrmMarketingSinkAccount_shape" CHECK (
    "headSequence" >= 0 AND "ackedSequence" >= 0 AND "ackedSequence" <= "headSequence"
);

-- A claimed delivery has no outcome; an accepted one names the sink's
-- message; a refused or skipped one names why, from a closed list.
ALTER TABLE "CrmCampaignDelivery" ADD CONSTRAINT "CrmCampaignDelivery_shape" CHECK (
    "language" IN ('bg', 'en')
    AND "deliveryKey" ~ '^[0-9a-f]{64}$'
    AND char_length("contactHash") BETWEEN 1 AND 128
    AND "version" >= 1
    AND (
        ("status" = 'SUBMITTING' AND "outcomeCode" IS NULL AND "sinkMessageId" IS NULL AND "settledAt" IS NULL AND NOT "reconciled")
        OR ("status" = 'ACCEPTED' AND "outcomeCode" IS NULL AND "sinkMessageId" IS NOT NULL AND "settledAt" IS NOT NULL)
        OR ("status" = 'REFUSED' AND "outcomeCode" IN ('SUPPRESSED_AT_PROVIDER', 'WITHDRAWN_AT_PROVIDER')
            AND "sinkMessageId" IS NULL AND "settledAt" IS NOT NULL AND NOT "reconciled")
        OR ("status" = 'SKIPPED' AND "outcomeCode" IN ('RESTRICTED', 'ADDRESS_CHANGED', 'UNSUBSCRIBED_FROM_LIST', 'SUPPRESSED',
                'NO_CONSENT_RECORDED', 'WITHDRAWN_FOR_PURPOSE', 'WITHDRAWN_FROM_EVERY_PURPOSE', 'CAMPAIGN_CANCELLED')
            AND "sinkMessageId" IS NULL AND "settledAt" IS NOT NULL AND NOT "reconciled")
    )
);

ALTER TABLE "CrmMarketingDispatchState" ADD CONSTRAINT "CrmMarketingDispatchState_shape" CHECK (
    "feedCursor" >= 0
    AND "version" >= 1
    AND ("holdCode" IS NULL OR "holdCode" = 'RESTORE_SUSPECTED')
    AND (("holdCode" IS NULL) = ("heldAt" IS NULL))
    AND (("releasedAt" IS NULL) = ("releasedByUserId" IS NULL))
);

-- A replayed stop is only ever a stop: a grant needs a form's evidence
-- (`CrmConsentEvent_grant_evidence`), and a lift is a person's.
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_provider_record_withdrawal"
    CHECK ("source" <> 'PROVIDER_RECORD' OR ("kind" = 'WITHDRAWN' AND "recordedByUserId" IS NULL));
ALTER TABLE "CrmSuppression" ADD CONSTRAINT "CrmSuppression_provider_record_stop"
    CHECK ("source" <> 'PROVIDER_RECORD' OR ("kind" = 'SUPPRESSED' AND "recordedByUserId" IS NULL));

-- ─── The sink's record is written once, and only moves forward ─────────────
CREATE OR REPLACE FUNCTION crm_marketing_sink_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'CRM_SINK_ENTRY_WRITTEN_ONCE: an entry in the sink''s record is never changed';
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_sink_entry_guard ON "CrmMarketingSinkEntry";
CREATE TRIGGER crm_marketing_sink_entry_guard
    BEFORE UPDATE ON "CrmMarketingSinkEntry"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_sink_entry_guard();

CREATE OR REPLACE FUNCTION crm_marketing_sink_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."headSequence" < OLD."headSequence" OR NEW."ackedSequence" < OLD."ackedSequence" THEN
        RAISE EXCEPTION 'CRM_SINK_ACCOUNT_FORWARD: the sink''s numbering and acknowledgement only move forward';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_sink_account_guard ON "CrmMarketingSinkAccount";
CREATE TRIGGER crm_marketing_sink_account_guard
    BEFORE UPDATE ON "CrmMarketingSinkAccount"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_sink_account_guard();

-- ─── A delivery is claimed while sending, and settles once ─────────────────
-- A claim (SUBMITTING, or SKIPPED when checked again) is for an ELIGIBLE
-- recipient of a SENDING campaign, from its approved revision, in the
-- recipient's language and to the address it was frozen with. Only a
-- reconciliation inserts an ACCEPTED delivery, marked reconciled. A delivery
-- moves once, from SUBMITTING, and what it is about never changes.
CREATE OR REPLACE FUNCTION crm_campaign_delivery_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    c record;
    r record;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_FRESH: a delivery starts at version 1';
        END IF;
        SELECT "status"::text AS status, "approvedRevisionId" INTO c FROM "CrmCampaign"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."campaignId";
        SELECT "campaignId", "decision"::text AS decision, "language", "contactHash" INTO r FROM "CrmCampaignRecipient"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."recipientId";
        IF c IS NULL OR r IS NULL OR r."campaignId" <> NEW."campaignId" OR r.decision <> 'ELIGIBLE'
           OR r."language" <> NEW."language" OR r."contactHash" IS DISTINCT FROM NEW."contactHash"
           OR c."approvedRevisionId" IS DISTINCT FROM NEW."revisionId" THEN
            RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_RECIPIENT: a delivery is an eligible recipient''s, from the approved revision, as frozen';
        END IF;
        IF NEW."status" = 'ACCEPTED' THEN
            IF NOT NEW."reconciled" THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_CLAIM: only a reconciliation records an accepted delivery directly';
            END IF;
        ELSIF NEW."status" IN ('SUBMITTING', 'SKIPPED') THEN
            IF c.status <> 'SENDING' OR (NEW."status" = 'SKIPPED' AND NEW."outcomeCode" = 'CAMPAIGN_CANCELLED') THEN
                RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_CLAIM: a delivery is claimed while its campaign is sending';
            END IF;
        ELSE
            RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_CLAIM: a delivery is claimed, or found in the sink';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" <> 'SUBMITTING' THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_SETTLED: a settled delivery is never changed';
    END IF;
    IF NEW."status" = 'SUBMITTING' THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_STEP: a delivery moves once, from SUBMITTING';
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."campaignId" IS DISTINCT FROM OLD."campaignId"
       OR NEW."recipientId" IS DISTINCT FROM OLD."recipientId" OR NEW."revisionId" IS DISTINCT FROM OLD."revisionId"
       OR NEW."deliveryKey" IS DISTINCT FROM OLD."deliveryKey" OR NEW."language" IS DISTINCT FROM OLD."language"
       OR NEW."contactHash" IS DISTINCT FROM OLD."contactHash" OR NEW."claimedAt" IS DISTINCT FROM OLD."claimedAt" THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_FROZEN: what a delivery is about never changes';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERY_VERSION: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_campaign_delivery_guard ON "CrmCampaignDelivery";
CREATE TRIGGER crm_campaign_delivery_guard
    BEFORE INSERT OR UPDATE ON "CrmCampaignDelivery"
    FOR EACH ROW EXECUTE FUNCTION crm_campaign_delivery_guard();

-- ─── CRM's read-back only moves forward; a hold is released by a person ────
CREATE OR REPLACE FUNCTION crm_marketing_dispatch_state_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."releasedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_FRESH: a dispatch state starts at version 1, never released';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_FROZEN: a dispatch state is its workspace''s';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_VERSION: every change moves the version by one';
    END IF;
    IF NEW."feedCursor" < OLD."feedCursor" THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_CURSOR: CRM''s read-back of the sink only moves forward';
    END IF;
    IF OLD."holdCode" IS NOT NULL AND NEW."holdCode" IS NULL
       AND (NEW."releasedByUserId" IS NULL OR NEW."releasedAt" IS NOT DISTINCT FROM OLD."releasedAt") THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_RELEASE: a hold is released only by a person, recorded';
    END IF;
    IF OLD."holdCode" IS NOT NULL AND NEW."holdCode" IS NOT NULL AND NEW."heldAt" IS DISTINCT FROM OLD."heldAt" THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_STATE_HOLD: a hold keeps when it was set';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_dispatch_state_guard ON "CrmMarketingDispatchState";
CREATE TRIGGER crm_marketing_dispatch_state_guard
    BEFORE INSERT OR UPDATE ON "CrmMarketingDispatchState"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_dispatch_state_guard();

-- ─── A campaign starts only while nothing is held, and completes settled ────
-- P09.2's decision guard, with START and RESUME refused while the workspace's
-- dispatch is held, and COMPLETE only once every eligible recipient's
-- delivery is settled.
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
    IF NEW."kind" IN ('START', 'RESUME') AND EXISTS (
        SELECT 1 FROM "CrmMarketingDispatchState"
         WHERE "tenantId" = NEW."tenantId" AND "holdCode" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'CRM_MARKETING_DISPATCH_HELD: campaigns are held until a person releases the hold';
    END IF;
    IF NEW."kind" = 'COMPLETE' AND EXISTS (
        SELECT 1 FROM "CrmCampaignRecipient" r
          LEFT JOIN "CrmCampaignDelivery" d ON d."tenantId" = r."tenantId" AND d."recipientId" = r."id"
         WHERE r."tenantId" = NEW."tenantId" AND r."campaignId" = NEW."campaignId" AND r."decision" = 'ELIGIBLE'
           AND (d."id" IS NULL OR d."status" = 'SUBMITTING')
    ) THEN
        RAISE EXCEPTION 'CRM_CAMPAIGN_DELIVERIES_OPEN: a campaign completes once every eligible recipient''s delivery is settled';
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

-- ─── Grants ─────────────────────────────────────────────────────────────────
-- The sink's entries are written once; a delivery, the sink's account and
-- the dispatch state move forward. Nothing here is deleted by `app_user`.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "CrmMarketingSinkEntry" TO app_user;
        REVOKE UPDATE ON "CrmMarketingSinkEntry" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmMarketingSinkAccount", "CrmCampaignDelivery", "CrmMarketingDispatchState" TO app_user;
        REVOKE DELETE ON "CrmMarketingSinkEntry", "CrmMarketingSinkAccount", "CrmCampaignDelivery", "CrmMarketingDispatchState" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmMarketingSinkEntry', 'CrmMarketingSinkAccount', 'CrmCampaignDelivery', 'CrmMarketingDispatchState'] LOOP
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
