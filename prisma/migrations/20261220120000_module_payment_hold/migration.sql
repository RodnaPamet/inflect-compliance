-- Inflect Business P12.2b: a payment whose result the provider could not
-- confirm holds the module subscription until the platform operator
-- reconciles it.
--
-- Additive only: one nullable column, one CHECK, and the forward-only
-- trigger gains the hold's rules. The event kind PAYMENT_UNCERTAIN was
-- declared by 20261220100000_module_subscriptions, so no enum changes here
-- and no running container meets a value its client does not know. No row
-- holds a payment until an operator sends the event, so nobody's access
-- moves with this migration.

ALTER TABLE "OrganizationModuleSubscription" ADD COLUMN "paymentHeldSince" TIMESTAMP(3);

-- A hold begins with the event that reported it, so it is never later than
-- the newest event the subscription has seen.
ALTER TABLE "OrganizationModuleSubscription" ADD CONSTRAINT "OrganizationModuleSubscription_hold_not_after_last_event"
    CHECK ("paymentHeldSince" IS NULL OR "paymentHeldSince" <= "lastEventAt");

-- The forward-only rules, unchanged, and the hold's. While a payment is
-- held, no write may make the subscription ACTIVE from another status or
-- raise its seats (NULL is unlimited); a hold keeps the moment it began; and
-- only a write reporting the OPERATOR provider, the reconciliation, ends it.
-- The one writer plans the same (`planModuleBillingEvent`); this holds it
-- for any other.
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
    IF OLD."paymentHeldSince" IS NOT NULL THEN
        IF NEW."paymentHeldSince" IS NULL THEN
            IF NEW."provider" <> 'OPERATOR' THEN
                RAISE EXCEPTION 'MODULE_SUBSCRIPTION_HOLD_OPERATOR_ONLY: only the operator reconciles a held payment';
            END IF;
        ELSIF NEW."paymentHeldSince" <> OLD."paymentHeldSince" THEN
            RAISE EXCEPTION 'MODULE_SUBSCRIPTION_HOLD_FROZEN: a hold keeps the moment it began';
        ELSIF (NEW."status" = 'ACTIVE' AND OLD."status" <> 'ACTIVE')
            OR (OLD."seats" IS NOT NULL AND (NEW."seats" IS NULL OR NEW."seats" > OLD."seats")) THEN
            RAISE EXCEPTION 'MODULE_SUBSCRIPTION_HOLD_NO_RAISE: nothing may give more while a payment is held';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
