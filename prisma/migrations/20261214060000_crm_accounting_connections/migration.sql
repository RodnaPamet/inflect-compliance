-- Inflect Business P07.2: CRM's accounting connections, and the customers and
-- items CRM records are linked to in a connected book.
--
-- An ACCOUNTING CONNECTION names a book finance connects CRM to: a provider
-- and finance's own label. It holds no credential (this deployment collects
-- none). FIXTURE is a synthetic test company inside Inflect, answering in the
-- provider's documented shapes; NULA is the real service, which this
-- deployment does not contact. Issuing invoices through a connection
-- (`writesEnabled`, P07.3) is off by default, and is admitted only on the
-- synthetic test company, after a capability check that passed, while the
-- connection is in use.
--
-- A CUSTOMER LINK names an account's customer id in that book, an ITEM LINK a
-- product's item id. One effective link per record and per external id on a
-- connection; a replaced or removed link is retired, never deleted, so which
-- customer an invoice went to stays answerable.
--
-- Additive: two enums and three tables, read and written by CRM alone (no
-- workspace in production holds CRM). Nothing here issues an invoice, sends
-- anything or contacts a provider.

-- CreateEnum
CREATE TYPE "CrmAccountingProvider" AS ENUM ('FIXTURE', 'NULA');

-- CreateEnum
CREATE TYPE "CrmAccountingLinkState" AS ENUM ('EFFECTIVE', 'RETIRED');

-- CreateTable
CREATE TABLE "CrmAccountingConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" "CrmAccountingProvider" NOT NULL,
    "connectionLabel" TEXT NOT NULL,
    "connectionLabelKey" TEXT NOT NULL,
    "writesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "capabilityCheckedAt" TIMESTAMP(3),
    "capabilityCheckedByUserId" TEXT,
    "capabilityOutcome" TEXT,
    "capabilityResultsJson" JSONB,
    "disabledAt" TIMESTAMP(3),
    "disabledByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmAccountingConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmAccountingCustomerLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalCustomerId" TEXT NOT NULL,
    "linkBasis" TEXT NOT NULL,
    "state" "CrmAccountingLinkState" NOT NULL DEFAULT 'EFFECTIVE',
    "linkedByUserId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredByUserId" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retireReasonCode" TEXT,
    "retiredCommandId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmAccountingCustomerLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmAccountingItemLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "externalItemId" TEXT NOT NULL,
    "linkBasis" TEXT NOT NULL,
    "state" "CrmAccountingLinkState" NOT NULL DEFAULT 'EFFECTIVE',
    "linkedByUserId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredByUserId" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retireReasonCode" TEXT,
    "retiredCommandId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmAccountingItemLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmAccountingConnection_tenantId_createdAt_idx" ON "CrmAccountingConnection"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingConnection_tenantId_id_key" ON "CrmAccountingConnection"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingConnection_tenantId_connectionLabelKey_key" ON "CrmAccountingConnection"("tenantId", "connectionLabelKey");

-- CreateIndex
CREATE INDEX "CrmAccountingCustomerLink_tenantId_connectionId_state_idx" ON "CrmAccountingCustomerLink"("tenantId", "connectionId", "state");

-- CreateIndex
CREATE INDEX "CrmAccountingCustomerLink_tenantId_accountId_idx" ON "CrmAccountingCustomerLink"("tenantId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingCustomerLink_tenantId_id_key" ON "CrmAccountingCustomerLink"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingCustomerLink_tenantId_commandId_key" ON "CrmAccountingCustomerLink"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "CrmAccountingItemLink_tenantId_connectionId_state_idx" ON "CrmAccountingItemLink"("tenantId", "connectionId", "state");

-- CreateIndex
CREATE INDEX "CrmAccountingItemLink_tenantId_productId_idx" ON "CrmAccountingItemLink"("tenantId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingItemLink_tenantId_id_key" ON "CrmAccountingItemLink"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAccountingItemLink_tenantId_commandId_key" ON "CrmAccountingItemLink"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "CrmAccountingConnection" ADD CONSTRAINT "CrmAccountingConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingCustomerLink" ADD CONSTRAINT "CrmAccountingCustomerLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingCustomerLink" ADD CONSTRAINT "CrmAccountingCustomerLink_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmAccountingConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingCustomerLink" ADD CONSTRAINT "CrmAccountingCustomerLink_tenantId_accountId_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "CrmAccount"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingItemLink" ADD CONSTRAINT "CrmAccountingItemLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingItemLink" ADD CONSTRAINT "CrmAccountingItemLink_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmAccountingConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmAccountingItemLink" ADD CONSTRAINT "CrmAccountingItemLink_tenantId_productId_fkey" FOREIGN KEY ("tenantId", "productId") REFERENCES "CrmProduct"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── One effective link per record and per external id ─────────────────────
CREATE UNIQUE INDEX "CrmAccountingCustomerLink_one_effective_per_account"
    ON "CrmAccountingCustomerLink"("tenantId", "connectionId", "accountId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmAccountingCustomerLink_one_effective_per_customer"
    ON "CrmAccountingCustomerLink"("tenantId", "connectionId", "externalCustomerId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmAccountingCustomerLink_one_unlink_per_command"
    ON "CrmAccountingCustomerLink"("tenantId", "retiredCommandId")
    WHERE "retireReasonCode" = 'UNLINKED';
CREATE UNIQUE INDEX "CrmAccountingItemLink_one_effective_per_product"
    ON "CrmAccountingItemLink"("tenantId", "connectionId", "productId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmAccountingItemLink_one_effective_per_item"
    ON "CrmAccountingItemLink"("tenantId", "connectionId", "externalItemId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmAccountingItemLink_one_unlink_per_command"
    ON "CrmAccountingItemLink"("tenantId", "retiredCommandId")
    WHERE "retireReasonCode" = 'UNLINKED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- A connection: a printable label and its folded key; a capability check is
-- recorded whole (when, by whom, its outcome and its results) or not at all;
-- disabled with who; and writes only on the synthetic test company, after a
-- passing check, while in use.
ALTER TABLE "CrmAccountingConnection" ADD CONSTRAINT "CrmAccountingConnection_shape"
    CHECK (
        "connectionLabel" ~ '^[^[:cntrl:]]{1,80}$'
        AND length("connectionLabelKey") BETWEEN 1 AND 80
        AND "version" >= 1
        AND ("capabilityOutcome" IS NULL OR "capabilityOutcome" IN ('PASSED', 'FAILED', 'BLOCKED'))
        AND (("capabilityCheckedAt" IS NULL) = ("capabilityOutcome" IS NULL))
        AND (("capabilityCheckedAt" IS NULL) = ("capabilityCheckedByUserId" IS NULL))
        AND (("capabilityCheckedAt" IS NULL) = ("capabilityResultsJson" IS NULL))
        AND ("capabilityResultsJson" IS NULL OR jsonb_typeof("capabilityResultsJson") = 'array')
        AND (("disabledAt" IS NULL) = ("disabledByUserId" IS NULL))
        AND (NOT "writesEnabled"
             OR ("provider" = 'FIXTURE' AND "capabilityOutcome" = 'PASSED' AND "disabledAt" IS NULL))
    );

-- A link names a numeric customer id, or an item id of up to 64 letters,
-- digits, dots, dashes and underscores, how it was checked, and is retired
-- exactly when every stamp of its retirement is present.
ALTER TABLE "CrmAccountingCustomerLink" ADD CONSTRAINT "CrmAccountingCustomerLink_shape"
    CHECK (
        "externalCustomerId" ~ '^[0-9]{1,18}$'
        AND "linkBasis" IN ('PROVIDER_CHECKED', 'TYPED')
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("retireReasonCode" IS NULL OR "retireReasonCode" IN ('REPLACED', 'UNLINKED'))
        AND (("state" = 'RETIRED') = ("retiredAt" IS NOT NULL))
        AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
        AND (("retiredAt" IS NULL) = ("retireReasonCode" IS NULL))
        AND (("retiredAt" IS NULL) = ("retiredCommandId" IS NULL))
    );
ALTER TABLE "CrmAccountingItemLink" ADD CONSTRAINT "CrmAccountingItemLink_shape"
    CHECK (
        "externalItemId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
        AND "linkBasis" IN ('PROVIDER_CHECKED', 'TYPED')
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("retireReasonCode" IS NULL OR "retireReasonCode" IN ('REPLACED', 'UNLINKED'))
        AND (("state" = 'RETIRED') = ("retiredAt" IS NOT NULL))
        AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
        AND (("retiredAt" IS NULL) = ("retireReasonCode" IS NULL))
        AND (("retiredAt" IS NULL) = ("retiredCommandId" IS NULL))
    );

-- ─── A connection starts unchecked, and every change moves its version ─────
-- It is created at version 1, in use, with writes off and no check recorded.
-- Its provider, creator and creation time never change, and any other change
-- moves the version by one.
CREATE OR REPLACE FUNCTION crm_accounting_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."writesEnabled" OR NEW."capabilityCheckedAt" IS NOT NULL
           OR NEW."disabledAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_ACCOUNTING_CONNECTION_FRESH: a connection starts at version 1, in use, unchecked, with writes off';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."provider" IS DISTINCT FROM OLD."provider" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_CONNECTION_FROZEN: a connection''s provider and creation are never changed';
    END IF;
    IF (to_jsonb(NEW) - 'updatedAt' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt' - 'version')
       AND NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_CONNECTION_VERSION: every change to a connection moves its version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_accounting_connection_guard ON "CrmAccountingConnection";
CREATE TRIGGER crm_accounting_connection_guard
    BEFORE INSERT OR UPDATE ON "CrmAccountingConnection"
    FOR EACH ROW EXECUTE FUNCTION crm_accounting_connection_guard();

-- ─── A link is made effective on a connection in use, and only retired ────
-- It is recorded effective, unretired, on a connection of its workspace that
-- is in use. Afterwards only its state and its retirement's stamps move, once:
-- effective to retired.
CREATE OR REPLACE FUNCTION crm_accounting_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state"::text <> 'EFFECTIVE' OR NEW."retiredAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_ACCOUNTING_LINK_FRESH: a link is recorded effective';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmAccountingConnection"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId" AND "disabledAt" IS NULL) THEN
            RAISE EXCEPTION 'CRM_ACCOUNTING_LINK_CONNECTION: a link is recorded on a connection of its workspace that is in use';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'retiredByUserId' - 'retiredAt' - 'retireReasonCode' - 'retiredCommandId')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'retiredByUserId' - 'retiredAt' - 'retireReasonCode' - 'retiredCommandId') THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_LINK_FROZEN: a recorded link is never rewritten';
    END IF;
    IF NEW."state" IS DISTINCT FROM OLD."state" THEN
        IF OLD."state"::text <> 'EFFECTIVE' OR NEW."state"::text <> 'RETIRED' THEN
            RAISE EXCEPTION 'CRM_ACCOUNTING_LINK_STEP: a link is only retired, once';
        END IF;
    ELSIF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
        RAISE EXCEPTION 'CRM_ACCOUNTING_LINK_STEP: a retirement''s stamps are set once, with the step';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_accounting_customer_link_guard ON "CrmAccountingCustomerLink";
CREATE TRIGGER crm_accounting_customer_link_guard
    BEFORE INSERT OR UPDATE ON "CrmAccountingCustomerLink"
    FOR EACH ROW EXECUTE FUNCTION crm_accounting_link_guard();
DROP TRIGGER IF EXISTS crm_accounting_item_link_guard ON "CrmAccountingItemLink";
CREATE TRIGGER crm_accounting_item_link_guard
    BEFORE INSERT OR UPDATE ON "CrmAccountingItemLink"
    FOR EACH ROW EXECUTE FUNCTION crm_accounting_link_guard();

-- None is deleted by the application. A tenant purge, run by the owning role
-- in the order of the live foreign keys, removes them.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmAccountingConnection" TO app_user;
        REVOKE DELETE ON "CrmAccountingConnection" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmAccountingCustomerLink" TO app_user;
        REVOKE DELETE ON "CrmAccountingCustomerLink" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "CrmAccountingItemLink" TO app_user;
        REVOKE DELETE ON "CrmAccountingItemLink" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on P07.1's tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmAccountingConnection', 'CrmAccountingCustomerLink', 'CrmAccountingItemLink'] LOOP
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
