-- Inflect Business P14.3: route once.
--
-- ErpIssuerRoute is a book's issuer authority timeline: from a cutover day
-- on, one issuer (the external handoff or ERP itself) issues the book's sales
-- documents. A revision is written once and never changed, revisions move
-- only forward in time, one per day and never inside a closed period, so two
-- issuers are never in force on one day.
--
-- ErpRoutedSource binds one approved source revision (a native order, a
-- manual entry or a CRM invoice request accepted by value) to the route in
-- force on its day, with the hash of what was received. One binding per
-- source revision and per event id: the same revision yields at most one
-- document whatever the route, and a replay keeps the first issuer. The
-- route, issuer, source and hash never change; only the review state moves.
--
-- Additive only: two new tables and three enums. Both are retained by the
-- tenant purge with their book (U21).

CREATE TYPE "ErpIssuer" AS ENUM ('EXTERNAL_HANDOFF', 'NATIVE_ERP');

CREATE TYPE "ErpSourceKind" AS ENUM ('NATIVE_ORDER', 'MANUAL_ENTRY', 'CRM_INVOICE_REQUEST');

CREATE TYPE "ErpRoutingStatus" AS ENUM ('ROUTED', 'EXTERNAL_CONFIRMED', 'HELD_FOR_REVIEW', 'REVIEWED');

CREATE TABLE "ErpIssuerRoute" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "issuer" "ErpIssuer" NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpIssuerRoute_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpRoutedSource" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "issuer" "ErpIssuer" NOT NULL,
    "sourceKind" "ErpSourceKind" NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "documentDay" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "grossMinor" INTEGER NOT NULL,
    "status" "ErpRoutingStatus" NOT NULL DEFAULT 'ROUTED',
    "holdCode" TEXT,
    "externalDocumentRef" TEXT,
    "reviewCode" TEXT,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "boundByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpRoutedSource_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpIssuerRoute_tenantId_bookId_effectiveFrom_idx" ON "ErpIssuerRoute"("tenantId", "bookId", "effectiveFrom");

CREATE UNIQUE INDEX "ErpIssuerRoute_bookId_revision_key" ON "ErpIssuerRoute"("bookId", "revision");

CREATE UNIQUE INDEX "ErpIssuerRoute_bookId_effectiveFrom_key" ON "ErpIssuerRoute"("bookId", "effectiveFrom");

CREATE INDEX "ErpRoutedSource_tenantId_bookId_status_idx" ON "ErpRoutedSource"("tenantId", "bookId", "status");

CREATE INDEX "ErpRoutedSource_tenantId_routeId_idx" ON "ErpRoutedSource"("tenantId", "routeId");

CREATE UNIQUE INDEX "ErpRoutedSource_tenantId_sourceKind_sourceRef_sourceRevisio_key" ON "ErpRoutedSource"("tenantId", "sourceKind", "sourceRef", "sourceRevision");

CREATE UNIQUE INDEX "ErpRoutedSource_tenantId_eventId_key" ON "ErpRoutedSource"("tenantId", "eventId");

ALTER TABLE "ErpIssuerRoute" ADD CONSTRAINT "ErpIssuerRoute_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpIssuerRoute" ADD CONSTRAINT "ErpIssuerRoute_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "ErpIssuerRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Invariants ────────────────────────────────────────────────────────────

ALTER TABLE "ErpIssuerRoute" ADD CONSTRAINT "ErpIssuerRoute_shape"
    CHECK ("revision" >= 1);

ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_shape"
    CHECK ("sourceRevision" >= 1
       AND "sourceRef" ~ '^[A-Za-z0-9._:-]{1,64}$'
       AND "eventId" ~ '^[A-Za-z0-9._:-]{8,100}$'
       AND "sourceHash" ~ '^[0-9a-f]{64}$'
       AND "contractVersion" IN ('erp-source/1', 'crm-invoice-request/1')
       AND (("sourceKind" = 'CRM_INVOICE_REQUEST') = ("contractVersion" = 'crm-invoice-request/1'))
       AND "currency" IN ('BGN', 'EUR')
       AND "grossMinor" BETWEEN -2000000000 AND 2000000000
       AND ("status" <> 'HELD_FOR_REVIEW' OR "holdCode" IS NOT NULL)
       AND ("holdCode" IS NULL OR "holdCode" IN ('LATE_PRIOR_PERIOD', 'CROSSES_CUTOVER', 'EXTERNAL_RESULT_UNRESOLVED'))
       AND (("status" = 'REVIEWED') = ("reviewCode" IS NOT NULL AND "reviewedByUserId" IS NOT NULL AND "reviewedAt" IS NOT NULL))
       AND ("reviewCode" IS NULL OR "reviewCode" IN ('CONFIRMED', 'VOIDED'))
       AND ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "boundByUserId")
       AND (("status" = 'EXTERNAL_CONFIRMED') = ("externalDocumentRef" IS NOT NULL) OR "status" = 'REVIEWED')
       AND ("status" <> 'EXTERNAL_CONFIRMED' OR "issuer" = 'EXTERNAL_HANDOFF')
       AND "version" >= 1);

-- A route revision is never changed: an authority is replaced by a new
-- revision. A new one is the next number, strictly after every earlier
-- revision's day, and never inside a closed period of its book.
CREATE OR REPLACE FUNCTION erp_issuer_route_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_rev integer;
    last_day date;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_ROUTE_FIXED: a route revision is never changed';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
    SELECT max("revision"), max("effectiveFrom") INTO last_rev, last_day
      FROM "ErpIssuerRoute" WHERE "bookId" = NEW."bookId";
    IF NEW."revision" <> COALESCE(last_rev, 0) + 1 THEN
        RAISE EXCEPTION 'ERP_ROUTE_FIXED: revisions are numbered in order';
    END IF;
    IF last_day IS NOT NULL AND NEW."effectiveFrom" <= last_day THEN
        RAISE EXCEPTION 'ERP_ROUTE_OVERLAP: a new authority starts after every earlier one';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpFiscalPeriod" p
                WHERE p."bookId" = NEW."bookId" AND p."status" = 'CLOSED' AND p."endsOn" >= NEW."effectiveFrom") THEN
        RAISE EXCEPTION 'ERP_ROUTE_IN_CLOSED_PERIOD: an authority never takes effect inside a closed period';
    END IF;
    -- A cutover on or before a day that already has a bound source would
    -- put two issuers on that day.
    IF EXISTS (SELECT 1 FROM "ErpRoutedSource" s
                WHERE s."bookId" = NEW."bookId" AND s."documentDay" >= NEW."effectiveFrom") THEN
        RAISE EXCEPTION 'ERP_ROUTE_BEHIND_BOUND_SOURCES: an authority starts after every day already routed';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_issuer_route_guard ON "ErpIssuerRoute";
CREATE TRIGGER erp_issuer_route_guard BEFORE INSERT OR UPDATE ON "ErpIssuerRoute"
    FOR EACH ROW EXECUTE FUNCTION erp_issuer_route_guard();

-- A binding's route, issuer, source and received content never change. The
-- route is the book's route in force on the document day; the review state
-- moves only forward: ROUTED → EXTERNAL_CONFIRMED or HELD_FOR_REVIEW,
-- HELD_FOR_REVIEW → REVIEWED.
CREATE OR REPLACE FUNCTION erp_routed_source_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    r RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "id", "issuer", "bookId" INTO r FROM "ErpIssuerRoute"
         WHERE "bookId" = NEW."bookId" AND "effectiveFrom" <= NEW."documentDay"
         ORDER BY "effectiveFrom" DESC LIMIT 1;
        IF NOT FOUND OR r."id" <> NEW."routeId" OR r."issuer" <> NEW."issuer" THEN
            RAISE EXCEPTION 'ERP_SOURCE_ROUTE_MISMATCH: a source is bound to the route in force on its day';
        END IF;
        IF NEW."status" NOT IN ('ROUTED', 'HELD_FOR_REVIEW') THEN
            RAISE EXCEPTION 'ERP_SOURCE_FIXED: a binding starts routed or held';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
       OR NEW."routeId" IS DISTINCT FROM OLD."routeId"
       OR NEW."issuer" IS DISTINCT FROM OLD."issuer"
       OR NEW."sourceKind" IS DISTINCT FROM OLD."sourceKind"
       OR NEW."sourceRef" IS DISTINCT FROM OLD."sourceRef"
       OR NEW."sourceRevision" IS DISTINCT FROM OLD."sourceRevision"
       OR NEW."sourceHash" IS DISTINCT FROM OLD."sourceHash"
       OR NEW."contractVersion" IS DISTINCT FROM OLD."contractVersion"
       OR NEW."eventId" IS DISTINCT FROM OLD."eventId"
       OR NEW."documentDay" IS DISTINCT FROM OLD."documentDay"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."grossMinor" IS DISTINCT FROM OLD."grossMinor"
       OR NEW."boundByUserId" IS DISTINCT FROM OLD."boundByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a binding''s route and content never change';
    END IF;
    IF OLD."status" IN ('EXTERNAL_CONFIRMED', 'REVIEWED') THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a settled binding is final';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT ((OLD."status" = 'ROUTED' AND NEW."status" IN ('EXTERNAL_CONFIRMED', 'HELD_FOR_REVIEW'))
             OR (OLD."status" = 'HELD_FOR_REVIEW' AND NEW."status" = 'REVIEWED')) THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a binding moves only forward';
    END IF;
    IF OLD."holdCode" IS NOT NULL AND NEW."holdCode" IS DISTINCT FROM OLD."holdCode" THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a hold''s reason is never rewritten';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_routed_source_guard ON "ErpRoutedSource";
CREATE TRIGGER erp_routed_source_guard BEFORE INSERT OR UPDATE ON "ErpRoutedSource"
    FOR EACH ROW EXECUTE FUNCTION erp_routed_source_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpIssuerRoute" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpIssuerRoute" FROM app_user;
        GRANT SELECT, INSERT, UPDATE ON "ErpRoutedSource" TO app_user;
        REVOKE DELETE ON "ErpRoutedSource" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpIssuerRoute', 'ErpRoutedSource']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_insert ON %I', t);
        EXECUTE format('CREATE POLICY tenant_isolation_insert ON %I FOR INSERT WITH CHECK ("tenantId" = current_setting(''app.tenant_id'', true)::text)', t);
        EXECUTE format('DROP POLICY IF EXISTS superuser_bypass ON %I', t);
        EXECUTE format('CREATE POLICY superuser_bypass ON %I USING (current_setting(''role'') != ''app_user'')', t);
        EXECUTE format('DROP POLICY IF EXISTS module_visibility ON %I', t);
        EXECUTE format(
            'CREATE POLICY module_visibility ON %I AS RESTRICTIVE FOR ALL '
            'USING (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '',''))) '
            'WITH CHECK (current_setting(''role'') != ''app_user'' OR ''ERP'' = ANY (string_to_array(current_setting(''app.held_modules'', true), '','')))',
            t);
    END LOOP;
END
$$;
