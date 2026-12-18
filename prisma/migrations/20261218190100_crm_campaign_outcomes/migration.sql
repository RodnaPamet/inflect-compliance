-- Inflect Business P09.3a: delivery outcomes.
--
-- The simulated sink reports what happened to a message it accepted, as a
-- provider does by webhook: delivered, delayed (a soft bounce), never
-- deliverable (a hard bounce), a complaint, an unsubscribe. It keeps its own
-- log of what it reported (`CrmMarketingSinkEvent`, the provider's side,
-- which a restore of CRM does not touch). CRM records each event once, by
-- the sink's id (`CrmCampaignDeliveryEvent`), with what it did about it: a
-- hard bounce or a complaint suppresses the address, an unsubscribe
-- withdraws consent for the message's purpose, each under an id derived from
-- the event. No open or click is kept: individual tracking is off.

-- CreateTable
CREATE TABLE "CrmMarketingSinkEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sinkMessageId" TEXT NOT NULL,
    "kind" "CrmMarketingEventKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "emittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmMarketingSinkEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmCampaignDeliveryEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "sinkMessageId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "kind" "CrmMarketingEventKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effect" TEXT NOT NULL,
    "effectFactId" TEXT,

    CONSTRAINT "CrmCampaignDeliveryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmMarketingSinkEvent_tenantId_emittedAt_idx" ON "CrmMarketingSinkEvent"("tenantId", "emittedAt");

-- CreateIndex
CREATE INDEX "CrmMarketingSinkEvent_tenantId_sinkMessageId_idx" ON "CrmMarketingSinkEvent"("tenantId", "sinkMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmMarketingSinkEvent_tenantId_id_key" ON "CrmMarketingSinkEvent"("tenantId", "id");

-- CreateIndex
CREATE INDEX "CrmCampaignDeliveryEvent_tenantId_campaignId_kind_idx" ON "CrmCampaignDeliveryEvent"("tenantId", "campaignId", "kind");

-- CreateIndex
CREATE INDEX "CrmCampaignDeliveryEvent_tenantId_sinkMessageId_idx" ON "CrmCampaignDeliveryEvent"("tenantId", "sinkMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDeliveryEvent_tenantId_id_key" ON "CrmCampaignDeliveryEvent"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmCampaignDeliveryEvent_tenantId_providerEventId_key" ON "CrmCampaignDeliveryEvent"("tenantId", "providerEventId");

-- AddForeignKey
ALTER TABLE "CrmMarketingSinkEvent" ADD CONSTRAINT "CrmMarketingSinkEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmMarketingSinkEvent" ADD CONSTRAINT "CrmMarketingSinkEvent_tenantId_sinkMessageId_fkey" FOREIGN KEY ("tenantId", "sinkMessageId") REFERENCES "CrmMarketingSinkMessage"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmCampaignDeliveryEvent" ADD CONSTRAINT "CrmCampaignDeliveryEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ─────────────────────────────────────────────────────────────────
-- What CRM did pairs with the event: a delivery or a delay is recorded; a
-- hard bounce or a complaint stops the address, finds it stopped, or finds
-- it lifted since; an unsubscribe withdraws consent, finds it withdrawn, or
-- finds it granted since; an event about a test send changes nothing. Every
-- effect but a recording names the fact it wrote or found.
ALTER TABLE "CrmCampaignDeliveryEvent" ADD CONSTRAINT "CrmCampaignDeliveryEvent_shape" CHECK (
    char_length("providerEventId") BETWEEN 1 AND 64
    AND char_length("sinkMessageId") BETWEEN 1 AND 64
    AND char_length("campaignId") BETWEEN 1 AND 64
    AND (
        ("effect" = 'TEST_SEND' AND "effectFactId" IS NULL)
        OR ("kind" IN ('DELIVERED', 'SOFT_BOUNCE') AND "effect" = 'RECORDED' AND "effectFactId" IS NULL)
        OR ("kind" IN ('HARD_BOUNCE', 'COMPLAINT') AND "effect" IN ('STOPPED', 'ALREADY_STOPPED', 'LIFTED_SINCE')
            AND char_length("effectFactId") BETWEEN 1 AND 64)
        OR ("kind" = 'UNSUBSCRIBED' AND "effect" IN ('WITHDRAWN', 'ALREADY_WITHDRAWN', 'GRANTED_SINCE')
            AND char_length("effectFactId") BETWEEN 1 AND 64)
    )
);

-- A stop from the sink is only ever a stop, never a person's: a bounce or a
-- complaint suppresses, an unsubscribe withdraws one purpose's consent.
ALTER TABLE "CrmSuppression" ADD CONSTRAINT "CrmSuppression_delivery_event_stop"
    CHECK ("source" <> 'DELIVERY_EVENT' OR ("kind" = 'SUPPRESSED' AND "recordedByUserId" IS NULL
        AND "suppressionCode" IN ('HARD_BOUNCE', 'COMPLAINT')));
ALTER TABLE "CrmConsentEvent" ADD CONSTRAINT "CrmConsentEvent_delivery_event_withdrawal"
    CHECK ("source" <> 'DELIVERY_EVENT' OR ("kind" = 'WITHDRAWN' AND "recordedByUserId" IS NULL
        AND "withdrawalCode" = 'UNSUBSCRIBED' AND "purposeKey" <> '*'));

-- ─── The sink's log keeps the order it reported in; both are written once ──
-- The sink stamps when it reported an event with its own clock, row by row,
-- so CRM reads events in the order they were reported.
CREATE OR REPLACE FUNCTION crm_marketing_sink_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_WRITTEN_ONCE: % rows are never changed', TG_TABLE_NAME;
    END IF;
    NEW."emittedAt" := clock_timestamp() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_marketing_sink_event_guard ON "CrmMarketingSinkEvent";
CREATE TRIGGER crm_marketing_sink_event_guard
    BEFORE INSERT OR UPDATE ON "CrmMarketingSinkEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_marketing_sink_event_guard();

DROP TRIGGER IF EXISTS crm_campaign_delivery_event_written_once ON "CrmCampaignDeliveryEvent";
CREATE TRIGGER crm_campaign_delivery_event_written_once
    BEFORE UPDATE ON "CrmCampaignDeliveryEvent"
    FOR EACH ROW EXECUTE FUNCTION crm_written_once();

-- ─── Grants ─────────────────────────────────────────────────────────────────
-- Both are written once, and neither is deleted by `app_user`.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "CrmMarketingSinkEvent", "CrmCampaignDeliveryEvent" TO app_user;
        REVOKE UPDATE, DELETE ON "CrmMarketingSinkEvent", "CrmCampaignDeliveryEvent" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmMarketingSinkEvent', 'CrmCampaignDeliveryEvent'] LOOP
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
