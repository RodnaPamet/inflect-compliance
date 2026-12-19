-- Inflect Business, microservice enabler E1: module events name their
-- published contract.
--
-- Every module event is written under a contract its module declares
-- (`src/lib/modules/<m>/events.ts`, published as
-- `docs/inflect-business/module-events.asyncapi.json`). The row records the
-- contract's name and version as they were when it was written, so another
-- process could consume it by name, and a worker that knows only an older
-- version of a contract leaves the row for one that knows it.
--
-- Additive only: two nullable columns. A row written before this deploy names
-- no contract and is published exactly as before; an older container writes
-- rows without them, which is the same thing.

ALTER TABLE "ModuleOutboxEvent" ADD COLUMN "eventName" TEXT;
ALTER TABLE "ModuleOutboxEvent" ADD COLUMN "eventVersion" INTEGER;

-- Both or neither; a version from 1; a name led by the module's root.
ALTER TABLE "ModuleOutboxEvent" ADD CONSTRAINT "ModuleOutboxEvent_contract_shape"
    CHECK (
        ("eventName" IS NULL) = ("eventVersion" IS NULL)
        AND ("eventVersion" IS NULL OR "eventVersion" >= 1)
        AND ("eventName" IS NULL OR "eventName" LIKE lower("module"::text) || '.%')
    );

-- The contract is part of what an event says: fixed when it is written.
CREATE OR REPLACE FUNCTION module_outbox_event_one_way() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."module" IS DISTINCT FROM OLD."module"
       OR NEW."jobName" IS DISTINCT FROM OLD."jobName"
       OR NEW."entityType" IS DISTINCT FROM OLD."entityType"
       OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
       OR NEW."policyRevision" IS DISTINCT FROM OLD."policyRevision"
       OR NEW."eventName" IS DISTINCT FROM OLD."eventName"
       OR NEW."eventVersion" IS DISTINCT FROM OLD."eventVersion"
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
