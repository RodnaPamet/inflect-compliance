-- Inflect Business P12.1a: an organization's commercial right to each module
-- offer (CRM, ERP, or both as Inflect Business), and the log of every module
-- billing event handed to the one writer (usecases/module-subscriptions.ts).
--
-- Additive only. Nothing reads the subscriptions for access in this deploy,
-- so no workspace's access moves; the reader's commercial term is P12.1b.

CREATE TYPE "ModuleOffer" AS ENUM ('CRM', 'ERP', 'BUSINESS');
CREATE TYPE "ModuleSubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'ENDED');
-- LIFECYCLE and PAYMENT_UNCERTAIN have no writer yet (P12.2c and P12.2b):
-- declared now so that every container's client knows them before any row
-- carries one.
CREATE TYPE "ModuleBillingProvider" AS ENUM ('SANDBOX', 'OPERATOR', 'STRIPE', 'LIFECYCLE');
CREATE TYPE "ModuleBillingEventKind" AS ENUM ('TRIAL_STARTED', 'ACTIVATED', 'PAYMENT_FAILED', 'PAYMENT_SUCCEEDED', 'PAYMENT_UNCERTAIN', 'SEATS_CHANGED', 'SUSPENDED', 'ENDED');
CREATE TYPE "ModuleBillingEventOutcome" AS ENUM ('APPLIED', 'IGNORED', 'STALE', 'REFUSED');

ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_MODULE_SUBSCRIPTION_CHANGED';

-- ═══════════════════════════════════════════════════════════════════
-- OrganizationModuleSubscription (organization-scoped, no tenantId)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE "OrganizationModuleSubscription" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "offer" "ModuleOffer" NOT NULL,
    "status" "ModuleSubscriptionStatus" NOT NULL,
    "provider" "ModuleBillingProvider" NOT NULL,
    "seats" INTEGER,
    "trialEndsAt" TIMESTAMP(3),
    "graceEndsAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "exportUntil" TIMESTAMP(3),
    "lastEventAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrganizationModuleSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrganizationModuleSubscription_organizationId_offer_key"
    ON "OrganizationModuleSubscription"("organizationId", "offer");
ALTER TABLE "OrganizationModuleSubscription" ADD CONSTRAINT "OrganizationModuleSubscription_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A seat count is a positive number of people; NULL is unlimited.
ALTER TABLE "OrganizationModuleSubscription" ADD CONSTRAINT "OrganizationModuleSubscription_seats_positive"
    CHECK ("seats" IS NULL OR ("seats" >= 1 AND "seats" <= 100000));
-- Each status carries exactly the dates it is judged by.
ALTER TABLE "OrganizationModuleSubscription" ADD CONSTRAINT "OrganizationModuleSubscription_status_shape"
    CHECK (
        ("status" <> 'TRIALING' OR ("trialEndsAt" IS NOT NULL AND "graceEndsAt" IS NOT NULL AND "graceEndsAt" >= "trialEndsAt"))
        AND ("status" <> 'PAST_DUE' OR "graceEndsAt" IS NOT NULL)
        AND (("status" = 'ENDED') = ("endedAt" IS NOT NULL))
        AND (("status" = 'ENDED') = ("exportUntil" IS NOT NULL))
        AND ("exportUntil" IS NULL OR "exportUntil" >= "endedAt")
    );
ALTER TABLE "OrganizationModuleSubscription" ADD CONSTRAINT "OrganizationModuleSubscription_version_positive"
    CHECK ("version" >= 1);

-- An update moves the version by one and only to a later event. A replayed
-- older event can never write the right back, whichever writer tries.
CREATE OR REPLACE FUNCTION organization_module_subscription_forward_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId" OR NEW."offer" IS DISTINCT FROM OLD."offer" THEN
        RAISE EXCEPTION 'MODULE_SUBSCRIPTION_IDENTITY_FROZEN: a subscription keeps its organization and offer';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'MODULE_SUBSCRIPTION_VERSION_CHAIN: version % does not follow %', NEW."version", OLD."version";
    END IF;
    IF NEW."lastEventAt" <= OLD."lastEventAt" THEN
        RAISE EXCEPTION 'MODULE_SUBSCRIPTION_STALE_EVENT: an update must apply a later event';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER organization_module_subscription_forward_only
    BEFORE UPDATE ON "OrganizationModuleSubscription"
    FOR EACH ROW EXECUTE FUNCTION organization_module_subscription_forward_only();

GRANT SELECT, INSERT, UPDATE ON "OrganizationModuleSubscription" TO app_user;
REVOKE DELETE ON "OrganizationModuleSubscription" FROM app_user;

-- ═══════════════════════════════════════════════════════════════════
-- ModuleBillingEvent (organization-scoped, written once)
-- ═══════════════════════════════════════════════════════════════════
CREATE TABLE "ModuleBillingEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" "ModuleBillingProvider" NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "offer" "ModuleOffer" NOT NULL,
    "kind" "ModuleBillingEventKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "seats" INTEGER,
    "seatsStated" BOOLEAN NOT NULL,
    "trialDays" INTEGER,
    "graceDays" INTEGER,
    "exitWindowDays" INTEGER,
    "fingerprint" TEXT NOT NULL,
    "outcome" "ModuleBillingEventOutcome" NOT NULL,
    "outcomeCode" TEXT,
    "subscriptionVersion" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ModuleBillingEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ModuleBillingEvent_provider_providerEventId_key"
    ON "ModuleBillingEvent"("provider", "providerEventId");
CREATE INDEX "ModuleBillingEvent_organizationId_receivedAt_idx"
    ON "ModuleBillingEvent"("organizationId", "receivedAt");
ALTER TABLE "ModuleBillingEvent" ADD CONSTRAINT "ModuleBillingEvent_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An event that reached the subscription (APPLIED: its state moved; IGNORED:
-- observed, state unchanged, but no older event may now apply) names the
-- version it wrote. A STALE or REFUSED event wrote nothing. Every outcome but
-- APPLIED says why.
ALTER TABLE "ModuleBillingEvent" ADD CONSTRAINT "ModuleBillingEvent_outcome_shape"
    CHECK (
        (("outcome" IN ('APPLIED', 'IGNORED')) = ("subscriptionVersion" IS NOT NULL))
        AND ("outcome" = 'APPLIED' OR "outcomeCode" IS NOT NULL)
    );
-- The plan lengths an event may name, in days (the catalogue's bounds).
ALTER TABLE "ModuleBillingEvent" ADD CONSTRAINT "ModuleBillingEvent_days_bounded"
    CHECK (
        ("trialDays" IS NULL OR ("trialDays" >= 1 AND "trialDays" <= 90))
        AND ("graceDays" IS NULL OR ("graceDays" >= 0 AND "graceDays" <= 60))
        AND ("exitWindowDays" IS NULL OR ("exitWindowDays" >= 1 AND "exitWindowDays" <= 365))
        AND ("seats" IS NULL OR ("seats" >= 1 AND "seats" <= 100000))
    );
-- An event that stated no seats carries none. Its NULL then means "keep the
-- subscription's seats", where a stated NULL means unlimited: the log keeps
-- the two apart so it can be folded through the planner again exactly.
ALTER TABLE "ModuleBillingEvent" ADD CONSTRAINT "ModuleBillingEvent_seats_stated"
    CHECK ("seatsStated" OR "seats" IS NULL);

CREATE OR REPLACE FUNCTION module_billing_event_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'MODULE_BILLING_EVENT_WRITTEN_ONCE: a module billing event is never changed';
END;
$$;
CREATE TRIGGER module_billing_event_written_once
    BEFORE UPDATE ON "ModuleBillingEvent"
    FOR EACH ROW EXECUTE FUNCTION module_billing_event_written_once();

GRANT SELECT, INSERT ON "ModuleBillingEvent" TO app_user;
REVOKE UPDATE, DELETE ON "ModuleBillingEvent" FROM app_user;
