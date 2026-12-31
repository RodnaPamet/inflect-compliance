-- Paying for a module by card, first step: the Stripe customer of an
-- organization, and which Stripe subscription stands behind a module
-- subscription.
--
-- Additive only: one table that starts empty and one nullable column. No
-- customer is made and no card is charged by this release, so nobody's access
-- moves.

CREATE TABLE "OrganizationBillingAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrganizationBillingAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrganizationBillingAccount_organizationId_key" ON "OrganizationBillingAccount"("organizationId");
CREATE UNIQUE INDEX "OrganizationBillingAccount_stripeCustomerId_key" ON "OrganizationBillingAccount"("stripeCustomerId");
-- RESTRICT: an organization whose card may still be charged is not dropped
-- with the only record of whom Stripe charges.
ALTER TABLE "OrganizationBillingAccount" ADD CONSTRAINT "OrganizationBillingAccount_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- NULL: no card pays for it (a trial, or a subscription the operator gave).
ALTER TABLE "OrganizationModuleSubscription" ADD COLUMN "stripeSubscriptionId" TEXT;

-- The organization's, and asked by no workspace.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        REVOKE ALL ON "OrganizationBillingAccount" FROM app_user;
    END IF;
END
$$;
