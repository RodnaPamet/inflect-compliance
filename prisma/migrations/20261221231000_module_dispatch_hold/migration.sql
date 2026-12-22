-- Inflect Business P13.2a: a hold on a workspace module's external dispatch
-- after a database restore. See ModuleDispatchHold in modules.prisma.

CREATE TABLE "ModuleDispatchHold" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "holdReason" TEXT NOT NULL,
    "restoredFromAt" TIMESTAMP(3) NOT NULL,
    "heldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "manifestJson" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "lastCheckedAt" TIMESTAMP(3),
    "lastChecksJson" JSONB,
    "releasedAt" TIMESTAMP(3),
    "releasedByUserId" TEXT,
    "republishedEvents" INTEGER,
    CONSTRAINT "ModuleDispatchHold_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ModuleDispatchHold_hold_reason_known" CHECK ("holdReason" IN ('RESTORE')),
    CONSTRAINT "ModuleDispatchHold_restore_point_past" CHECK ("restoredFromAt" <= "heldAt"),
    CONSTRAINT "ModuleDispatchHold_release_shape" CHECK (
        ("releasedAt" IS NULL AND "releasedByUserId" IS NULL AND "republishedEvents" IS NULL)
        OR ("releasedAt" IS NOT NULL AND "releasedByUserId" IS NOT NULL AND "republishedEvents" >= 0
            AND "lastChecksJson" IS NOT NULL))
);

CREATE INDEX "ModuleDispatchHold_tenantId_module_releasedAt_idx"
    ON "ModuleDispatchHold"("tenantId", "module", "releasedAt");
-- One open hold per workspace and module.
CREATE UNIQUE INDEX "ModuleDispatchHold_one_open"
    ON "ModuleDispatchHold"("tenantId", "module") WHERE "releasedAt" IS NULL;

ALTER TABLE "ModuleDispatchHold" ADD CONSTRAINT "ModuleDispatchHold_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Placed once, released once. What the hold says about the restore never
-- changes; the checks may be re-run while it is open; a release is final.
CREATE OR REPLACE FUNCTION module_dispatch_hold_one_way() RETURNS trigger AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."module" IS DISTINCT FROM OLD."module"
       OR NEW."holdReason" IS DISTINCT FROM OLD."holdReason"
       OR NEW."restoredFromAt" IS DISTINCT FROM OLD."restoredFromAt"
       OR NEW."heldAt" IS DISTINCT FROM OLD."heldAt"
       OR NEW."manifestJson" IS DISTINCT FROM OLD."manifestJson" THEN
        RAISE EXCEPTION 'MODULE_DISPATCH_HOLD_FROZEN: a hold keeps what it says about the restore'
            USING ERRCODE = 'P0001';
    END IF;
    IF OLD."releasedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'MODULE_DISPATCH_HOLD_RELEASED: a released hold is final'
            USING ERRCODE = 'P0001';
    END IF;
    IF NEW."version" IS DISTINCT FROM OLD."version" + 1 THEN
        RAISE EXCEPTION 'MODULE_DISPATCH_HOLD_VERSION: every change moves the version by one'
            USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS module_dispatch_hold_one_way ON "ModuleDispatchHold";
CREATE TRIGGER module_dispatch_hold_one_way
    BEFORE UPDATE ON "ModuleDispatchHold"
    FOR EACH ROW EXECUTE FUNCTION module_dispatch_hold_one_way();

-- The application reads, runs the checks and releases; the operator's
-- script (the owning role) places a hold; nothing deletes one but the
-- tenant's own cascade.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, UPDATE ON "ModuleDispatchHold" TO app_user;
        REVOKE INSERT, DELETE ON "ModuleDispatchHold" FROM app_user;
    END IF;
END
$$;
ALTER TABLE "ModuleDispatchHold" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ModuleDispatchHold" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ModuleDispatchHold";
CREATE POLICY tenant_isolation ON "ModuleDispatchHold"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ModuleDispatchHold";
CREATE POLICY tenant_isolation_insert ON "ModuleDispatchHold"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ModuleDispatchHold";
CREATE POLICY superuser_bypass ON "ModuleDispatchHold"
    USING (current_setting('role') != 'app_user');


-- ─── A reply a restore made uncertain (P13.2a) ──────────────────────────────
-- A restored database can hold a reply QUEUED or SENDING that the lost
-- timeline already sent. Placing a restore hold settles each one UNKNOWN with
-- RESTORE_UNCERTAIN, so it is never sent again on a guess: a person records
-- what the mailbox shows, as for any unknown reply.
ALTER TABLE "CrmMailReply" DROP CONSTRAINT "CrmMailReply_shape";
ALTER TABLE "CrmMailReply" ADD CONSTRAINT "CrmMailReply_shape"
    CHECK (
        "commandId" ~ '^[A-Za-z0-9._:-]{8,200}$'
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "replyRecipientHash" ~ '^[0-9a-f]{64}$'
        AND "version" >= 1
        AND ("bodyRemovedAt" IS NULL OR "replyBody" IS NULL)
        AND ("providerMessageId" IS NULL OR "providerMessageId" ~ '^[^[:cntrl:]]{1,200}$')
        AND ("outcomeCode" IS NULL OR "outcomeCode" IN (
                'AUTHOR_NOT_ALLOWED', 'CONNECTION_REVOKED', 'CONNECTION_PAUSED', 'SENDING_NOT_GRANTED',
                'PROVIDER_REFUSED', 'GRANT_REVOKED', 'PROVIDER_UNAVAILABLE',
                'RECIPIENT_SUPPRESSED',
                'TIMEOUT', 'UNEXPECTED_ANSWER', 'STALLED', 'RESTORE_UNCERTAIN'))
        AND (("status" IN ('QUEUED', 'SENDING', 'SENT', 'CANCELLED')) = ("outcomeCode" IS NULL))
        AND ("status" <> 'SUPPRESSED' OR "outcomeCode" = 'RECIPIENT_SUPPRESSED')
        AND ("status" NOT IN ('UNKNOWN', 'RESOLVED_SENT', 'RESOLVED_NOT_SENT')
             OR "outcomeCode" IN ('TIMEOUT', 'UNEXPECTED_ANSWER', 'STALLED', 'RESTORE_UNCERTAIN'))
        AND ("status" <> 'FAILED'
             OR ("sendingAt" IS NULL AND "outcomeCode" IN ('AUTHOR_NOT_ALLOWED', 'CONNECTION_REVOKED', 'CONNECTION_PAUSED', 'SENDING_NOT_GRANTED'))
             OR ("sendingAt" IS NOT NULL AND "outcomeCode" IN ('PROVIDER_REFUSED', 'GRANT_REVOKED', 'PROVIDER_UNAVAILABLE')))
        AND ("status" NOT IN ('QUEUED', 'CANCELLED', 'SUPPRESSED') OR "sendingAt" IS NULL)
        AND ("status" NOT IN ('SENDING', 'SENT', 'UNKNOWN', 'RESOLVED_SENT', 'RESOLVED_NOT_SENT') OR "sendingAt" IS NOT NULL)
        AND (("status" IN ('QUEUED', 'SENDING')) = ("settledAt" IS NULL))
        AND (("status" = 'SENT') = ("providerMessageId" IS NOT NULL))
        AND (("status" = 'SENT') = ("sentMessageId" IS NOT NULL))
        AND (("status" = 'SENT') = ("deliveryState" IS NOT NULL))
        AND ("deliveryCheckedAt" IS NULL OR "deliveryState" IS NOT NULL)
        AND (("status" = 'CANCELLED') = ("cancelledByUserId" IS NOT NULL))
        AND (("status" IN ('RESOLVED_SENT', 'RESOLVED_NOT_SENT')) = ("resolvedAt" IS NOT NULL))
        AND (("resolvedAt" IS NULL) = ("resolvedByUserId" IS NULL))
    );
