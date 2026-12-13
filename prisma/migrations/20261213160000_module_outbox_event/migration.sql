-- Inflect Business P02.3b: the transactional outbox for module events.
--
-- A module records an event about one of its records in the SAME transaction
-- as the change and its audit row. The `module-outbox-dispatch` job publishes
-- committed rows to the queue, once, and only while the workspace holds the
-- module; the consumer stamps the row in the transaction of its own effect.
-- Additive only: one new table. No module writes an event yet, so this deploy
-- changes nothing anybody sees.

CREATE TABLE "ModuleOutboxEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" "GrantedModule" NOT NULL,
    "jobName" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "policyRevision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "heldBackAt" TIMESTAMP(3),
    "heldBackCode" TEXT,
    "consumedAt" TIMESTAMP(3),
    CONSTRAINT "ModuleOutboxEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ModuleOutboxEvent_tenantId_createdAt_idx" ON "ModuleOutboxEvent"("tenantId", "createdAt");
CREATE INDEX "ModuleOutboxEvent_publishedAt_heldBackAt_createdAt_idx" ON "ModuleOutboxEvent"("publishedAt", "heldBackAt", "createdAt");
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A module's event is consumed by a job of that module.
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_job_of_its_module"
    CHECK ("jobName" LIKE lower("module"::text) || '-%');
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_policy_revision_positive"
    CHECK ("policyRevision" >= 1);
-- Published or held back, never both; a code exactly when held back; consumed
-- only once published.
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_one_outcome"
    CHECK ("publishedAt" IS NULL OR "heldBackAt" IS NULL);
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_held_back_code"
    CHECK (("heldBackAt" IS NULL) = ("heldBackCode" IS NULL));
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_consumed_after_published"
    CHECK ("consumedAt" IS NULL OR "publishedAt" IS NOT NULL);

-- What an event says is fixed when it is written, and each stamp is set once.
CREATE OR REPLACE FUNCTION module_outbox_event_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."module" IS DISTINCT FROM OLD."module"
       OR NEW."jobName" IS DISTINCT FROM OLD."jobName"
       OR NEW."entityType" IS DISTINCT FROM OLD."entityType"
       OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
       OR NEW."policyRevision" IS DISTINCT FROM OLD."policyRevision"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'MODULE_OUTBOX_EVENT_FROZEN: an event is fixed when it is written';
    END IF;
    IF (OLD."publishedAt" IS NOT NULL AND NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt")
       OR (OLD."heldBackAt" IS NOT NULL AND (NEW."heldBackAt" IS DISTINCT FROM OLD."heldBackAt"
                                            OR NEW."heldBackCode" IS DISTINCT FROM OLD."heldBackCode"))
       OR (OLD."consumedAt" IS NOT NULL AND NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt") THEN
        RAISE EXCEPTION 'MODULE_OUTBOX_EVENT_STAMPED: a stamp is set once';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS module_outbox_event_one_way ON "ModuleOutboxEvent";
CREATE TRIGGER module_outbox_event_one_way
    BEFORE UPDATE ON "ModuleOutboxEvent"
    FOR EACH ROW EXECUTE FUNCTION module_outbox_event_one_way();

-- The application writes and stamps; only the owning role (the dispatcher's
-- retention sweep, the tenant purge) deletes.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ModuleOutboxEvent" TO app_user;
        REVOKE DELETE ON "ModuleOutboxEvent" FROM app_user;
    END IF;
END
$$;
ALTER TABLE "ModuleOutboxEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ModuleOutboxEvent" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ModuleOutboxEvent";
CREATE POLICY tenant_isolation ON "ModuleOutboxEvent"
    USING ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS tenant_isolation_insert ON "ModuleOutboxEvent";
CREATE POLICY tenant_isolation_insert ON "ModuleOutboxEvent"
    FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
DROP POLICY IF EXISTS superuser_bypass ON "ModuleOutboxEvent";
CREATE POLICY superuser_bypass ON "ModuleOutboxEvent"
    USING (current_setting('role') != 'app_user');

-- A module's event is written, read and stamped only by a transaction whose
-- context holds the module (`app.held_modules`, as on the task engine).
-- RESTRICTIVE, so it is ANDed with the policies above and only narrows.
DROP POLICY IF EXISTS module_visibility ON "ModuleOutboxEvent";
CREATE POLICY module_visibility ON "ModuleOutboxEvent"
    AS RESTRICTIVE
    FOR ALL
    USING (
        current_setting('role') != 'app_user'
        OR "module"::text = ANY (string_to_array(current_setting('app.held_modules', true), ','))
    )
    WITH CHECK (
        current_setting('role') != 'app_user'
        OR "module"::text = ANY (string_to_array(current_setting('app.held_modules', true), ','))
    );
