-- Inflect Business P10.2: CRM reads stock, and never writes it.
--
-- A workspace connects ONE stock system at a time (the authoritative source):
-- CRM reads each order line's availability from it, with the provider's
-- source time, and mirrors the deliveries and returns it reports onto the
-- order's lines, each movement once by its source id. CRM reserves, moves,
-- adjusts and values nothing. The only provider is SYNTHETIC, answered in
-- process from two fixture tables that nothing in the product writes.
--
-- The checks and triggers below hold the mirror: a movement is kept whatever
-- came of it (APPLIED, or REJECTED with a reason), and written once; an
-- applied line counts against an order line through an effective item link in
-- the provider's unit, and never takes the line past what was ordered, nor
-- returns more than was delivered; a sales order moves to partially
-- fulfilled or fulfilled only with an applied movement behind it.
--
-- Additive apart from the sales order's guard, its event check and its event
-- guard, replaced to admit the FULFILMENT step. No workspace in production
-- holds CRM.

CREATE TYPE "CrmStockProvider" AS ENUM ('SYNTHETIC');

CREATE TYPE "CrmStockLinkState" AS ENUM ('EFFECTIVE', 'RETIRED');

CREATE TYPE "CrmStockMovementKind" AS ENUM ('DELIVERY', 'RETURN');

CREATE TYPE "CrmStockMovementState" AS ENUM ('APPLIED', 'REJECTED');

ALTER TABLE "CrmSalesOrderEvent" ADD COLUMN     "movementId" TEXT;

CREATE TABLE "CrmStockConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" "CrmStockProvider" NOT NULL,
    "connectionLabel" TEXT NOT NULL,
    "connectionLabelKey" TEXT NOT NULL,
    "movementCursor" TEXT,
    "movementsReadAt" TIMESTAMP(3),
    "movementsReadOutcome" TEXT,
    "disabledAt" TIMESTAMP(3),
    "disabledByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmStockConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmStockItemLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "externalItemId" TEXT NOT NULL,
    "providerUnitCode" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "state" "CrmStockLinkState" NOT NULL DEFAULT 'EFFECTIVE',
    "linkedByUserId" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredByUserId" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retireReasonCode" TEXT,
    "retiredCommandId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandFingerprint" TEXT NOT NULL,

    CONSTRAINT "CrmStockItemLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmStockMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "kind" "CrmStockMovementKind",
    "state" "CrmStockMovementState" NOT NULL,
    "reasonCode" TEXT,
    "orderReference" TEXT NOT NULL,
    "orderId" TEXT,
    "deliveryReference" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmStockMovement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmStockMovementLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "externalItemId" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "quantity" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "lotCode" TEXT,
    "orderLinePosition" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmStockMovementLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmStockFixtureBalance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "externalItemId" TEXT NOT NULL,
    "itemLabel" TEXT,
    "unitCode" TEXT NOT NULL,
    "warehouseCode" TEXT NOT NULL,
    "lotCode" TEXT,
    "onHand" TEXT NOT NULL,
    "reserved" TEXT NOT NULL,
    "sourceTime" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmStockFixtureBalance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CrmStockFixtureMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "sourceId" TEXT NOT NULL,
    "movementKind" TEXT NOT NULL,
    "orderReference" TEXT NOT NULL,
    "deliveryReference" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "linesJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmStockFixtureMovement_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CrmStockConnection_tenantId_createdAt_idx" ON "CrmStockConnection"("tenantId", "createdAt");

CREATE UNIQUE INDEX "CrmStockConnection_tenantId_id_key" ON "CrmStockConnection"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockConnection_tenantId_connectionLabelKey_key" ON "CrmStockConnection"("tenantId", "connectionLabelKey");

CREATE INDEX "CrmStockItemLink_tenantId_connectionId_state_idx" ON "CrmStockItemLink"("tenantId", "connectionId", "state");

CREATE INDEX "CrmStockItemLink_tenantId_productId_idx" ON "CrmStockItemLink"("tenantId", "productId");

CREATE UNIQUE INDEX "CrmStockItemLink_tenantId_id_key" ON "CrmStockItemLink"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockItemLink_tenantId_commandId_key" ON "CrmStockItemLink"("tenantId", "commandId");

CREATE INDEX "CrmStockMovement_tenantId_orderId_readAt_idx" ON "CrmStockMovement"("tenantId", "orderId", "readAt");

CREATE INDEX "CrmStockMovement_tenantId_connectionId_readAt_idx" ON "CrmStockMovement"("tenantId", "connectionId", "readAt");

CREATE UNIQUE INDEX "CrmStockMovement_tenantId_id_key" ON "CrmStockMovement"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockMovement_tenantId_connectionId_sourceId_key" ON "CrmStockMovement"("tenantId", "connectionId", "sourceId");

CREATE UNIQUE INDEX "CrmStockMovementLine_tenantId_id_key" ON "CrmStockMovementLine"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockMovementLine_tenantId_movementId_position_key" ON "CrmStockMovementLine"("tenantId", "movementId", "position");

CREATE INDEX "CrmStockFixtureBalance_tenantId_connectionId_externalItemId_idx" ON "CrmStockFixtureBalance"("tenantId", "connectionId", "externalItemId");

CREATE UNIQUE INDEX "CrmStockFixtureBalance_tenantId_id_key" ON "CrmStockFixtureBalance"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockFixtureMovement_tenantId_id_key" ON "CrmStockFixtureMovement"("tenantId", "id");

CREATE UNIQUE INDEX "CrmStockFixtureMovement_tenantId_connectionId_seq_key" ON "CrmStockFixtureMovement"("tenantId", "connectionId", "seq");

ALTER TABLE "CrmStockConnection" ADD CONSTRAINT "CrmStockConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockItemLink" ADD CONSTRAINT "CrmStockItemLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockItemLink" ADD CONSTRAINT "CrmStockItemLink_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmStockConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmStockItemLink" ADD CONSTRAINT "CrmStockItemLink_tenantId_productId_fkey" FOREIGN KEY ("tenantId", "productId") REFERENCES "CrmProduct"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmStockMovement" ADD CONSTRAINT "CrmStockMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockMovement" ADD CONSTRAINT "CrmStockMovement_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmStockConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmStockMovement" ADD CONSTRAINT "CrmStockMovement_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "CrmSalesOrder"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmStockMovementLine" ADD CONSTRAINT "CrmStockMovementLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockMovementLine" ADD CONSTRAINT "CrmStockMovementLine_tenantId_movementId_fkey" FOREIGN KEY ("tenantId", "movementId") REFERENCES "CrmStockMovement"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockFixtureBalance" ADD CONSTRAINT "CrmStockFixtureBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockFixtureBalance" ADD CONSTRAINT "CrmStockFixtureBalance_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmStockConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "CrmStockFixtureMovement" ADD CONSTRAINT "CrmStockFixtureMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmStockFixtureMovement" ADD CONSTRAINT "CrmStockFixtureMovement_tenantId_connectionId_fkey" FOREIGN KEY ("tenantId", "connectionId") REFERENCES "CrmStockConnection"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── One stock connection in use per workspace; one effective link each ────
CREATE UNIQUE INDEX "CrmStockConnection_one_in_use"
    ON "CrmStockConnection"("tenantId")
    WHERE "disabledAt" IS NULL;
CREATE UNIQUE INDEX "CrmStockItemLink_one_effective_per_product"
    ON "CrmStockItemLink"("tenantId", "connectionId", "productId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmStockItemLink_one_effective_per_item"
    ON "CrmStockItemLink"("tenantId", "connectionId", "externalItemId")
    WHERE "state" = 'EFFECTIVE';
CREATE UNIQUE INDEX "CrmStockItemLink_one_unlink_per_command"
    ON "CrmStockItemLink"("tenantId", "retiredCommandId")
    WHERE "retireReasonCode" = 'UNLINKED';

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- A connection: a printable label and its folded key; stopped with who; the
-- last read of the provider's movements recorded whole, with an outcome from
-- a closed list.
ALTER TABLE "CrmStockConnection" ADD CONSTRAINT "CrmStockConnection_shape"
    CHECK (
        "connectionLabel" ~ '^[^[:cntrl:]]{1,80}$'
        AND length("connectionLabelKey") BETWEEN 1 AND 80
        AND "version" >= 1
        AND (("disabledAt" IS NULL) = ("disabledByUserId" IS NULL))
        AND ("movementCursor" IS NULL OR "movementCursor" ~ '^[^[:cntrl:]]{1,200}$')
        AND (("movementsReadAt" IS NULL) = ("movementsReadOutcome" IS NULL))
        AND ("movementsReadOutcome" IS NULL OR "movementsReadOutcome" IN
             ('CAUGHT_UP', 'MORE_TO_READ', 'PROVIDER_FAILED', 'UNREADABLE_SOURCE', 'CURSOR_MOVED'))
    );

-- A link names an item id and the provider's unit code, the product's unit
-- label, and is retired exactly when every stamp of its retirement is present.
ALTER TABLE "CrmStockItemLink" ADD CONSTRAINT "CrmStockItemLink_shape"
    CHECK (
        "externalItemId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'
        AND "providerUnitCode" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$'
        AND length(btrim("unitLabel")) BETWEEN 1 AND 20
        AND "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND ("retireReasonCode" IS NULL OR "retireReasonCode" IN ('REPLACED', 'UNLINKED'))
        AND (("state" = 'RETIRED') = ("retiredAt" IS NOT NULL))
        AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
        AND (("retiredAt" IS NULL) = ("retireReasonCode" IS NULL))
        AND (("retiredAt" IS NULL) = ("retiredCommandId" IS NULL))
    );

-- A movement: the provider's source id and a hash of it as read; refused
-- exactly when it carries a reason from the closed list; applied only with
-- its kind and the order it counts on.
ALTER TABLE "CrmStockMovement" ADD CONSTRAINT "CrmStockMovement_shape"
    CHECK (
        "sourceId" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
        AND "sourceHash" ~ '^[0-9a-f]{64}$'
        AND "orderReference" ~ '^[^[:cntrl:]]{1,100}$'
        AND ("deliveryReference" IS NULL OR "deliveryReference" ~ '^[^[:cntrl:]]{1,100}$')
        AND (("state" = 'REJECTED') = ("reasonCode" IS NOT NULL))
        AND ("reasonCode" IS NULL OR "reasonCode" IN (
            'UNREADABLE', 'UNKNOWN_ORDER', 'ORDER_NOT_CONFIRMED', 'ORDER_CANCELLED', 'UNKNOWN_ITEM',
            'UNIT_MISMATCH', 'ITEM_NOT_ON_ORDER', 'AMBIGUOUS_LINE', 'OVER_DELIVERY', 'OVER_RETURN',
            'DUPLICATE_DELIVERY_REFERENCE'))
        AND ("state" <> 'APPLIED' OR ("kind" IS NOT NULL AND "orderId" IS NOT NULL))
        AND ("kind" IS NOT NULL OR "reasonCode" = 'UNREADABLE')
    );

-- A line: the provider's item, unit, warehouse and lot, and a quantity more
-- than zero; the order line it counts against only on an applied movement
-- (the trigger below holds that pairing).
ALTER TABLE "CrmStockMovementLine" ADD CONSTRAINT "CrmStockMovementLine_shape"
    CHECK (
        "position" BETWEEN 1 AND 100
        AND "externalItemId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'
        AND "unitCode" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$'
        AND "quantity" ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
        AND "quantity" !~ '^0+(\.0+)?$'
        AND "warehouseCode" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'
        AND ("lotCode" IS NULL OR "lotCode" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')
        AND ("orderLinePosition" IS NULL OR "orderLinePosition" BETWEEN 1 AND 100)
    );

-- A sales order's step: FULFILMENT names the movement that moved the order
-- between confirmed, partially fulfilled and fulfilled; no other step names one.
ALTER TABLE "CrmSalesOrderEvent" DROP CONSTRAINT IF EXISTS "CrmSalesOrderEvent_shape";
ALTER TABLE "CrmSalesOrderEvent" ADD CONSTRAINT "CrmSalesOrderEvent_shape"
    CHECK (
        "commandFingerprint" ~ '^[0-9a-f]{64}$'
        AND "toVersion" >= 1
        AND (("kind" = 'FULFILMENT') = ("movementId" IS NOT NULL))
        AND (
            ("kind" = 'CREATED' AND "fromStatus" IS NULL AND "toStatus" = 'DRAFT' AND "toVersion" = 1
                AND "channel" IS NULL AND "occurredAt" IS NULL AND "reasonCode" IS NULL)
            OR ("kind" = 'CONFIRMED' AND "fromStatus" = 'DRAFT' AND "toStatus" = 'CONFIRMED' AND "toVersion" > 1
                AND "channel" IN ('EMAIL', 'PHONE', 'IN_PERSON', 'SIGNED_DOCUMENT', 'PURCHASE_ORDER')
                AND "occurredAt" IS NOT NULL AND "reasonCode" IS NULL)
            OR ("kind" = 'CANCELLED' AND "fromStatus" IN ('DRAFT', 'CONFIRMED') AND "toStatus" = 'CANCELLED' AND "toVersion" > 1
                AND "channel" IS NULL AND "occurredAt" IS NULL
                AND "reasonCode" IN ('CUSTOMER_REQUEST', 'NOT_CONFIRMED', 'PRICE_ERROR', 'DUPLICATE', 'OTHER'))
            OR ("kind" = 'FULFILMENT' AND "fromStatus" IN ('CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED')
                AND "toStatus" IN ('PARTIALLY_FULFILLED', 'FULFILLED') AND "fromStatus" <> "toStatus" AND "toVersion" > 1
                AND "channel" IS NULL AND "occurredAt" IS NULL AND "reasonCode" IS NULL)
        )
    );

-- ─── A connection starts fresh; a person's change moves its version ───────
-- It is created at version 1, in use, with nothing read yet. Its provider,
-- creator and creation time never change. A person's change (label, in use
-- or not) moves the version by one; the movement cursor and the last read's
-- time and outcome are background facts that move none, and only while the
-- connection is in use.
CREATE OR REPLACE FUNCTION crm_stock_connection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NEW."disabledAt" IS NOT NULL OR NEW."movementCursor" IS NOT NULL
           OR NEW."movementsReadAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_STOCK_CONNECTION_FRESH: a stock connection starts at version 1, in use, with nothing read';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."provider" IS DISTINCT FROM OLD."provider" OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
        RAISE EXCEPTION 'CRM_STOCK_CONNECTION_FROZEN: a stock connection''s provider and creation are never changed';
    END IF;
    IF (to_jsonb(NEW) - 'updatedAt' - 'version' - 'movementCursor' - 'movementsReadAt' - 'movementsReadOutcome')
       IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt' - 'version' - 'movementCursor' - 'movementsReadAt' - 'movementsReadOutcome') THEN
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_STOCK_CONNECTION_VERSION: every change a person makes to a stock connection moves its version by one';
        END IF;
    ELSIF NEW."version" IS DISTINCT FROM OLD."version" THEN
        RAISE EXCEPTION 'CRM_STOCK_CONNECTION_VERSION: reading the provider moves no version';
    END IF;
    IF (NEW."movementCursor" IS DISTINCT FROM OLD."movementCursor"
        OR NEW."movementsReadAt" IS DISTINCT FROM OLD."movementsReadAt")
       AND (OLD."disabledAt" IS NOT NULL OR NEW."disabledAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'CRM_STOCK_CONNECTION_STOPPED: a stopped stock connection reads nothing';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stock_connection_guard ON "CrmStockConnection";
CREATE TRIGGER crm_stock_connection_guard
    BEFORE INSERT OR UPDATE ON "CrmStockConnection"
    FOR EACH ROW EXECUTE FUNCTION crm_stock_connection_guard();

-- ─── A link is made on a connection in use, in the product's unit ─────────
-- It is recorded effective, unretired, on a connection of its workspace that
-- is in use, with the product's unit label as it stands. Afterwards only its
-- state and its retirement's stamps move, once: effective to retired.
CREATE OR REPLACE FUNCTION crm_stock_item_link_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state"::text <> 'EFFECTIVE' OR NEW."retiredAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_STOCK_LINK_FRESH: a stock link is recorded effective';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmStockConnection"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId" AND "disabledAt" IS NULL) THEN
            RAISE EXCEPTION 'CRM_STOCK_LINK_CONNECTION: a stock link is recorded on a connection of its workspace that is in use';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "CrmProduct"
                        WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."productId" AND "unitLabel" = NEW."unitLabel") THEN
            RAISE EXCEPTION 'CRM_STOCK_LINK_UNIT: a stock link records its product''s unit as it stands';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'retiredByUserId' - 'retiredAt' - 'retireReasonCode' - 'retiredCommandId')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'retiredByUserId' - 'retiredAt' - 'retireReasonCode' - 'retiredCommandId') THEN
        RAISE EXCEPTION 'CRM_STOCK_LINK_FROZEN: a recorded stock link is never rewritten';
    END IF;
    IF NEW."state" IS DISTINCT FROM OLD."state" THEN
        IF OLD."state"::text <> 'EFFECTIVE' OR NEW."state"::text <> 'RETIRED' THEN
            RAISE EXCEPTION 'CRM_STOCK_LINK_STEP: a stock link is only retired, once';
        END IF;
    ELSIF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
        RAISE EXCEPTION 'CRM_STOCK_LINK_STEP: a retirement''s stamps are set once, with the step';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stock_item_link_guard ON "CrmStockItemLink";
CREATE TRIGGER crm_stock_item_link_guard
    BEFORE INSERT OR UPDATE ON "CrmStockItemLink"
    FOR EACH ROW EXECUTE FUNCTION crm_stock_item_link_guard();

-- ─── A movement is read once, from a connection in use, and kept ──────────
-- An applied movement names an order of its workspace that is confirmed,
-- partially fulfilled or fulfilled. Nothing about a movement changes after.
CREATE OR REPLACE FUNCTION crm_stock_movement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_WRITTEN_ONCE: a stock movement read from the provider is never changed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "CrmStockConnection"
                    WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."connectionId" AND "disabledAt" IS NULL) THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_CONNECTION: a stock movement is read from a connection of its workspace that is in use';
    END IF;
    IF NEW."state" = 'APPLIED' AND NOT EXISTS (
        SELECT 1 FROM "CrmSalesOrder"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."orderId"
           AND "status" IN ('CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED')) THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_ORDER: a movement counts only on a confirmed order';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stock_movement_guard ON "CrmStockMovement";
CREATE TRIGGER crm_stock_movement_guard
    BEFORE INSERT OR UPDATE ON "CrmStockMovement"
    FOR EACH ROW EXECUTE FUNCTION crm_stock_movement_guard();

-- ─── An applied line stays within the order line ───────────────────────────
-- A line of an applied movement names an order line, counts against it only
-- through an effective link of the movement's connection whose provider unit
-- is the line's and whose product and unit label are the order line's, and
-- never takes the order line past what was ordered (delivered less returned)
-- nor returns more than was delivered. The order's stock lock serialises the
-- sums with every other movement of the order. A line of a refused movement
-- names no order line. Lines are never changed.
CREATE OR REPLACE FUNCTION crm_stock_movement_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    mv record;
    ol record;
    delivered numeric;
    returned numeric;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_WRITTEN_ONCE: a stock movement''s lines are never changed';
    END IF;
    SELECT "connectionId", "kind", "state", "orderId" INTO mv
      FROM "CrmStockMovement" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_MOVEMENT: a line belongs to a movement of its workspace';
    END IF;
    IF mv."state" <> 'APPLIED' THEN
        IF NEW."orderLinePosition" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_REFUSED: a refused movement counts on no order line';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."orderLinePosition" IS NULL THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_ORDER: an applied line names the order line it counts against';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('crm-stock-order:' || NEW."tenantId" || ':' || mv."orderId"));
    SELECT "productId", "unitLabel", "quantity" INTO ol
      FROM "CrmSalesOrderLine"
     WHERE "tenantId" = NEW."tenantId" AND "orderId" = mv."orderId" AND "position" = NEW."orderLinePosition";
    IF NOT FOUND OR ol."productId" IS NULL OR NOT EXISTS (
        SELECT 1 FROM "CrmStockItemLink"
         WHERE "tenantId" = NEW."tenantId" AND "connectionId" = mv."connectionId" AND "state" = 'EFFECTIVE'
           AND "externalItemId" = NEW."externalItemId" AND "providerUnitCode" = NEW."unitCode"
           AND "productId" = ol."productId" AND "unitLabel" = ol."unitLabel") THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_ITEM: an applied line counts against its order line through an effective link in the provider''s unit';
    END IF;
    SELECT
        COALESCE(sum(l."quantity"::numeric) FILTER (WHERE m."kind" = 'DELIVERY'), 0),
        COALESCE(sum(l."quantity"::numeric) FILTER (WHERE m."kind" = 'RETURN'), 0)
      INTO delivered, returned
      FROM "CrmStockMovementLine" l
      JOIN "CrmStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
     WHERE l."tenantId" = NEW."tenantId" AND m."orderId" = mv."orderId" AND m."state" = 'APPLIED'
       AND l."orderLinePosition" = NEW."orderLinePosition";
    IF mv."kind" = 'DELIVERY' THEN
        delivered := delivered + NEW."quantity"::numeric;
    ELSE
        returned := returned + NEW."quantity"::numeric;
    END IF;
    IF returned > delivered THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_OVER_RETURN: more is never returned than was delivered';
    END IF;
    IF delivered - returned > ol."quantity"::numeric THEN
        RAISE EXCEPTION 'CRM_STOCK_MOVEMENT_LINE_OVER_DELIVERY: an order line is never delivered past what was ordered';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_stock_movement_line_guard ON "CrmStockMovementLine";
CREATE TRIGGER crm_stock_movement_line_guard
    BEFORE INSERT OR UPDATE ON "CrmStockMovementLine"
    FOR EACH ROW EXECUTE FUNCTION crm_stock_movement_line_guard();

-- ─── The sales order's graph gains its fulfilment steps ───────────────────
-- As P10.1's guard, and: a confirmed order moves to partially fulfilled or
-- fulfilled, a partially fulfilled one to fulfilled, a fulfilled one back to
-- partially fulfilled (a return), each only with an applied movement of the
-- order behind it. Cancelling stays a draft's or a confirmed order's.
CREATE OR REPLACE FUNCTION crm_sales_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    rev record;
    q record;
    deal_account text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'status' - 'statusChangedAt' - 'confirmedAt' - 'confirmationChannel' - 'cancelReasonCode' - 'version' - 'updatedAt')
           IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'statusChangedAt' - 'confirmedAt' - 'confirmationChannel' - 'cancelReasonCode' - 'version' - 'updatedAt') THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_FROZEN: a sales order''s terms are never changed';
        END IF;
        IF NEW."status" = OLD."status" THEN
            IF NEW."version" IS DISTINCT FROM OLD."version" OR NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt"
               OR NEW."confirmationChannel" IS DISTINCT FROM OLD."confirmationChannel"
               OR NEW."cancelReasonCode" IS DISTINCT FROM OLD."cancelReasonCode"
               OR NEW."statusChangedAt" IS DISTINCT FROM OLD."statusChangedAt" THEN
                RAISE EXCEPTION 'CRM_SALES_ORDER_STEP: every step moves the status and the version by one';
            END IF;
            RETURN NEW;
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_STEP: every step moves the status and the version by one';
        END IF;
        IF NOT ((OLD."status" = 'DRAFT' AND NEW."status" IN ('CONFIRMED', 'CANCELLED'))
                OR (OLD."status" = 'CONFIRMED' AND NEW."status" IN ('CANCELLED', 'PARTIALLY_FULFILLED', 'FULFILLED'))
                OR (OLD."status" = 'PARTIALLY_FULFILLED' AND NEW."status" = 'FULFILLED')
                OR (OLD."status" = 'FULFILLED' AND NEW."status" = 'PARTIALLY_FULFILLED')) THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_GRAPH: a sales order moves from draft to confirmed or cancelled, from confirmed to cancelled or into fulfilment, and between partially fulfilled and fulfilled';
        END IF;
        IF OLD."confirmedAt" IS NOT NULL
           AND (NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt" OR NEW."confirmationChannel" IS DISTINCT FROM OLD."confirmationChannel") THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_CONFIRMATION: a confirmation is recorded once and kept';
        END IF;
        IF NEW."status" <> 'CONFIRMED' AND OLD."confirmedAt" IS NULL AND NEW."confirmedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_CONFIRMATION: only a confirmation records one';
        END IF;
        IF NEW."status" IN ('PARTIALLY_FULFILLED', 'FULFILLED') AND NOT EXISTS (
            SELECT 1 FROM "CrmStockMovement"
             WHERE "tenantId" = NEW."tenantId" AND "orderId" = NEW."id" AND "state" = 'APPLIED') THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_FULFILMENT: an order is fulfilled only by movements read from the stock provider';
        END IF;
        IF NEW."status" = 'CANCELLED' AND EXISTS (
            SELECT 1 FROM "CrmInvoiceIntent" WHERE "tenantId" = NEW."tenantId" AND "revisionId" = NEW."revisionId") THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_INVOICE_INTENT: an order finance already has is not cancelled; finance holds its entry instead';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "quoteId", "revisionNumber", "status", "currency", "netMinor", "taxMinor", "grossMinor", "contentHash", "lineCount"
      INTO rev
      FROM "CrmQuoteRevision" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."revisionId";
    IF NOT FOUND OR rev."status" IS DISTINCT FROM 'ACCEPTED' THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_NOT_ACCEPTED: only an accepted revision is ordered';
    END IF;
    IF rev."quoteId" IS DISTINCT FROM NEW."quoteId" OR rev."revisionNumber" IS DISTINCT FROM NEW."revisionNumber"
       OR rev."currency" IS DISTINCT FROM NEW."currency" OR rev."netMinor" IS DISTINCT FROM NEW."netMinor"
       OR rev."taxMinor" IS DISTINCT FROM NEW."taxMinor" OR rev."grossMinor" IS DISTINCT FROM NEW."grossMinor"
       OR rev."contentHash" IS DISTINCT FROM NEW."contentHash" OR rev."lineCount" IS DISTINCT FROM NEW."lineCount" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_REVISION: a sales order copies its revision''s quote, number, currency, amounts, content hash and line count';
    END IF;
    SELECT "quoteNumber", "dealId" INTO q
      FROM "CrmQuote" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."quoteId";
    SELECT "accountId" INTO deal_account
      FROM "CrmDeal" WHERE "tenantId" = NEW."tenantId" AND "id" = q."dealId";
    IF q."quoteNumber" IS DISTINCT FROM NEW."quoteNumber" OR q."dealId" IS DISTINCT FROM NEW."dealId"
       OR deal_account IS DISTINCT FROM NEW."accountId" THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_QUOTE: a sales order names its quote''s number and deal and the deal''s account';
    END IF;
    IF NEW."status" IS DISTINCT FROM 'DRAFT' OR NEW."version" <> 1 OR NEW."confirmedAt" IS NOT NULL
       OR NEW."confirmationChannel" IS NOT NULL OR NEW."cancelReasonCode" IS NOT NULL THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_FRESH: a sales order starts a draft at version 1';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── An event records the step its order just took, once ───────────────────
-- As P10.1's guard, and: a FULFILMENT step names an applied movement of the
-- order.
CREATE OR REPLACE FUNCTION crm_sales_order_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ord record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'orderNote') IS DISTINCT FROM (to_jsonb(OLD) - 'orderNote')
           OR (NEW."orderNote" IS DISTINCT FROM OLD."orderNote"
               AND NOT (OLD."orderNote" ~ '^v[12]:' AND NEW."orderNote" ~ '^v2:')) THEN
            RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_WRITTEN_ONCE: a sales order''s history is never changed';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "status", "version", "confirmedAt", "confirmationChannel", "cancelReasonCode" INTO ord
      FROM "CrmSalesOrder" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."orderId";
    IF NOT FOUND OR ord."status" IS DISTINCT FROM NEW."toStatus" OR ord."version" IS DISTINCT FROM NEW."toVersion"
       OR (NEW."kind" = 'CONFIRMED' AND (ord."confirmedAt" IS DISTINCT FROM NEW."occurredAt"
                                         OR ord."confirmationChannel" IS DISTINCT FROM NEW."channel"))
       OR (NEW."kind" = 'CANCELLED' AND ord."cancelReasonCode" IS DISTINCT FROM NEW."reasonCode") THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_STEP: an event names the step its order just took';
    END IF;
    IF NEW."kind" = 'FULFILMENT' AND NOT EXISTS (
        SELECT 1 FROM "CrmStockMovement"
         WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."movementId" AND "orderId" = NEW."orderId" AND "state" = 'APPLIED') THEN
        RAISE EXCEPTION 'CRM_SALES_ORDER_EVENT_MOVEMENT: a fulfilment step names an applied movement of its order';
    END IF;
    RETURN NEW;
END;
$$;

-- None is deleted by the application, and the provider's fixture tables are
-- read only: nothing in the product writes the synthetic warehouse. A tenant
-- purge, run by the owning role, removes them with the workspace.
DO $$
DECLARE
    t text;
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        FOREACH t IN ARRAY ARRAY['CrmStockConnection', 'CrmStockItemLink'] LOOP
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
            EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
        END LOOP;
        FOREACH t IN ARRAY ARRAY['CrmStockMovement', 'CrmStockMovementLine'] LOOP
            EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
            EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM app_user', t);
        END LOOP;
        FOREACH t IN ARRAY ARRAY['CrmStockFixtureBalance', 'CrmStockFixtureMovement'] LOOP
            EXECUTE format('GRANT SELECT ON %I TO app_user', t);
            EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON %I FROM app_user', t);
        END LOOP;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
-- Tenant isolation and CRM's RESTRICTIVE module policy, as on the order tables.
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['CrmStockConnection', 'CrmStockItemLink', 'CrmStockMovement', 'CrmStockMovementLine',
                             'CrmStockFixtureBalance', 'CrmStockFixtureMovement'] LOOP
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
