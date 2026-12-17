-- Inflect Business P08.1: CRM's channel connections, a team mailbox or a
-- calendar each granted separately. See prisma/schema/crm-channels.prisma.


-- CreateEnum
CREATE TYPE "CrmChannelKind" AS ENUM ('MAILBOX', 'CALENDAR');

-- CreateEnum
CREATE TYPE "CrmChannelProvider" AS ENUM ('SYNTHETIC');

-- CreateTable
CREATE TABLE "CrmChannelConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "CrmChannelKind" NOT NULL,
    "provider" "CrmChannelProvider" NOT NULL,
    "connectionLabel" TEXT NOT NULL,
    "connectionLabelKey" TEXT NOT NULL,
    "channelAddress" TEXT NOT NULL,
    "channelAddressHash" TEXT NOT NULL,
    "grantToken" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contentEnabledAt" TIMESTAMP(3),
    "contentEnabledByUserId" TEXT,
    "replyEnabledAt" TIMESTAMP(3),
    "replyEnabledByUserId" TEXT,
    "writeEnabledAt" TIMESTAMP(3),
    "writeEnabledByUserId" TEXT,
    "assigneeUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncOutcome" TEXT,
    "lastSyncCode" TEXT,
    "syncFailureCount" INTEGER NOT NULL DEFAULT 0,
    "syncCursor" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "lastCheckedByUserId" TEXT,
    "lastCheckOutcome" TEXT,
    "lastCheckCode" TEXT,
    "syncPausedAt" TIMESTAMP(3),
    "syncPausedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmChannelConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmChannelConnection_tenantId_kind_createdAt_idx" ON "CrmChannelConnection"("tenantId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "CrmChannelConnection_tenantId_channelAddressHash_idx" ON "CrmChannelConnection"("tenantId", "channelAddressHash");

-- CreateIndex
CREATE UNIQUE INDEX "CrmChannelConnection_tenantId_id_key" ON "CrmChannelConnection"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CrmChannelConnection" ADD CONSTRAINT "CrmChannelConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Shape ──────────────────────────────────────────────────────────────────
-- A mailbox may read content, and reply only with content; a calendar may
-- write events and nothing else. Every stamp comes with its person. A revoked
-- grant has no token, and a token is present until it is revoked.
ALTER TABLE "CrmChannelConnection" ADD CONSTRAINT "CrmChannelConnection_shape"
    CHECK (
        "connectionLabel" ~ '^[^[:cntrl:]]{1,80}$'
        AND length("connectionLabelKey") BETWEEN 1 AND 80
        AND "channelAddressHash" ~ '^[0-9a-f]{64}$'
        AND "version" >= 1
        AND "syncFailureCount" >= 0
        AND "assigneeUserIds" IS NOT NULL
        AND cardinality("assigneeUserIds") <= 50
        AND array_position("assigneeUserIds", NULL) IS NULL
        AND (("contentEnabledAt" IS NULL) = ("contentEnabledByUserId" IS NULL))
        AND (("replyEnabledAt" IS NULL) = ("replyEnabledByUserId" IS NULL))
        AND (("writeEnabledAt" IS NULL) = ("writeEnabledByUserId" IS NULL))
        AND (("syncPausedAt" IS NULL) = ("syncPausedByUserId" IS NULL))
        AND (("revokedAt" IS NULL) = ("revokedByUserId" IS NULL))
        AND (("revokedAt" IS NULL) = ("grantToken" IS NOT NULL))
        AND ("lastSyncOutcome" IS NULL OR "lastSyncOutcome" IN ('OK', 'FAILED', 'REVOKED'))
        AND (("lastSyncAt" IS NULL) = ("lastSyncOutcome" IS NULL))
        AND ("lastSyncCode" IS NULL OR "lastSyncCode" ~ '^[A-Z][A-Z0-9_]{1,63}$')
        AND ("lastCheckOutcome" IS NULL OR "lastCheckOutcome" IN ('OK', 'FAILED', 'REVOKED'))
        AND (("lastCheckedAt" IS NULL) = ("lastCheckOutcome" IS NULL))
        AND (("lastCheckedAt" IS NULL) = ("lastCheckedByUserId" IS NULL))
        AND ("lastCheckCode" IS NULL OR "lastCheckCode" ~ '^[A-Z][A-Z0-9_]{1,63}$')
        AND (CASE "kind"::text
                WHEN 'MAILBOX' THEN "writeEnabledAt" IS NULL
                                    AND ("replyEnabledAt" IS NULL OR "contentEnabledAt" IS NOT NULL)
                WHEN 'CALENDAR' THEN "contentEnabledAt" IS NULL AND "replyEnabledAt" IS NULL
                ELSE false
             END)
    );

-- One live connection per workspace, kind and address.
CREATE UNIQUE INDEX "CrmChannelConnection_one_live_per_address"
    ON "CrmChannelConnection"("tenantId", "kind", "channelAddressHash")
    WHERE "revokedAt" IS NULL;

-- ─── A connection starts fresh, moves its version, and a revocation is final ─
-- It is created at version 1 with the least access, unpaused, never synced and
-- not revoked. Its kind, provider, address and creation never change; a
-- manager's change moves the version by one. A revoked connection changes no more,
-- apart from the key-rotation sweeps' re-wrap of its encrypted address.
CREATE OR REPLACE FUNCTION crm_channel_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."contentEnabledAt" IS NOT NULL OR NEW."replyEnabledAt" IS NOT NULL
           OR NEW."writeEnabledAt" IS NOT NULL OR NEW."syncPausedAt" IS NOT NULL OR NEW."revokedAt" IS NOT NULL
           OR NEW."lastSyncAt" IS NOT NULL OR NEW."syncCursor" IS NOT NULL OR NEW."syncFailureCount" <> 0
           OR NEW."lastCheckedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FRESH: a connection starts at version 1 with the least access, never synced or checked';
        END IF;
        RETURN NEW;
    END IF;
    -- The key-rotation sweeps re-wrap the encrypted columns with a raw UPDATE:
    -- ciphertext in, `v2:` ciphertext out, every other column unchanged.
    IF (to_jsonb(NEW) - 'channelAddress' - 'grantToken' - 'updatedAt')
           = (to_jsonb(OLD) - 'channelAddress' - 'grantToken' - 'updatedAt')
       AND (NEW."channelAddress" IS NOT DISTINCT FROM OLD."channelAddress"
            OR (OLD."channelAddress" ~ '^v[12]:' AND NEW."channelAddress" ~ '^v2:'))
       AND (NEW."grantToken" IS NOT DISTINCT FROM OLD."grantToken"
            OR (OLD."grantToken" ~ '^v[12]:' AND NEW."grantToken" ~ '^v2:')) THEN
        RETURN NEW;
    END IF;
    IF OLD."revokedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_REVOKED: a revoked connection is never changed';
    END IF;
    IF NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."provider" IS DISTINCT FROM OLD."provider"
       OR NEW."channelAddressHash" IS DISTINCT FROM OLD."channelAddressHash"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_FROZEN: a connection''s kind, provider, address and creation are never changed';
    END IF;
    -- A manager's change (anything but the sync and check results) moves the
    -- version by one; a sync or check result alone leaves it where it was, so
    -- a background synchronisation never makes a manager's page stale.
    IF (to_jsonb(NEW) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'updatedAt' - 'version' - 'lastSyncAt' - 'lastSyncOutcome' - 'lastSyncCode'
            - 'syncFailureCount' - 'syncCursor' - 'lastCheckedAt' - 'lastCheckedByUserId' - 'lastCheckOutcome' - 'lastCheckCode') THEN
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a manager''s change to a connection moves its version by one';
        END IF;
    ELSIF NEW."version" <> OLD."version" THEN
        RAISE EXCEPTION 'CRM_CHANNEL_CONNECTION_VERSION: a sync or check result moves no version';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_channel_connection_guard ON "CrmChannelConnection";
CREATE TRIGGER crm_channel_connection_guard
    BEFORE INSERT OR UPDATE ON "CrmChannelConnection"
    FOR EACH ROW EXECUTE FUNCTION crm_channel_connection_guard();

-- Never deleted by the application. A tenant purge, run by the owning role,
-- removes it with the tenant.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "CrmChannelConnection" TO app_user;
        REVOKE DELETE ON "CrmChannelConnection" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on CRM's other tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmChannelConnection'] LOOP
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
