-- P16.H (owner decisions, 2026-12-22): a second approver for ERP's own
-- correction of something the external issuer already issued.
--
-- "ErpCorrectionApprovalRule" is a workspace's choice: the row's existence
-- means the second approver is asked for, no row means one reviewer is
-- enough, as before. It is turned on once by a person and never off, so the
-- row is written once and never changed or deleted.
--
-- "ErpRoutedSource" gains the first approval: who and when. Both or neither,
-- never by who bound the source, and never by who then confirms it. The
-- guard trigger refuses confirming such a correction without one.
--
-- Additive: one table and two nullable columns. A binding written before
-- keeps NULL.

CREATE TABLE "ErpCorrectionApprovalRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "turnedOnByUserId" TEXT NOT NULL,
    "turnedOnAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCorrectionApprovalRule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErpCorrectionApprovalRule_tenantId_key" ON "ErpCorrectionApprovalRule"("tenantId");

ALTER TABLE "ErpCorrectionApprovalRule" ADD CONSTRAINT "ErpCorrectionApprovalRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpRoutedSource" ADD COLUMN "firstApprovedByUserId" TEXT, ADD COLUMN "firstApprovedAt" TIMESTAMP(3);

ALTER TABLE "ErpRoutedSource" ADD CONSTRAINT "ErpRoutedSource_first_approval"
    CHECK ((("firstApprovedByUserId" IS NULL) = ("firstApprovedAt" IS NULL))
       AND ("firstApprovedByUserId" IS NULL OR "firstApprovedByUserId" <> "boundByUserId")
       AND ("firstApprovedByUserId" IS NULL OR "reviewCode" IS DISTINCT FROM 'CONFIRMED' OR "firstApprovedByUserId" <> "reviewedByUserId"));

CREATE OR REPLACE FUNCTION erp_correction_approval_rule_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_CORRECTION_APPROVAL_PERMANENT: the second approver is turned on once and never off';
END;
$$;
CREATE TRIGGER erp_correction_approval_rule_guard BEFORE UPDATE ON "ErpCorrectionApprovalRule"
    FOR EACH ROW EXECUTE FUNCTION erp_correction_approval_rule_guard();

CREATE OR REPLACE FUNCTION erp_routed_source_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    r RECORD;
    corrected RECORD;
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
        IF NEW."firstApprovedByUserId" IS NOT NULL OR NEW."firstApprovedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_SOURCE_FIXED: a binding starts with no approval';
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
    -- The first of two approvals is recorded once, on a held source.
    IF (NEW."firstApprovedByUserId" IS DISTINCT FROM OLD."firstApprovedByUserId"
        OR NEW."firstApprovedAt" IS DISTINCT FROM OLD."firstApprovedAt")
       AND NOT (OLD."firstApprovedByUserId" IS NULL AND OLD."status" = 'HELD_FOR_REVIEW' AND NEW."status" = 'HELD_FOR_REVIEW') THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a first approval is recorded once, on a held source';
    END IF;
    -- ERP's own correction of what the external issuer issued, confirmed where
    -- the workspace asks for a second approver.
    IF NEW."status" = 'REVIEWED' AND NEW."reviewCode" = 'CONFIRMED' AND NEW."issuer" = 'NATIVE_ERP'
       AND EXISTS (SELECT 1 FROM "ErpCorrectionApprovalRule" a WHERE a."tenantId" = NEW."tenantId") THEN
        SELECT "issuer", "status", "reviewCode" INTO corrected FROM "ErpRoutedSource"
         WHERE "tenantId" = NEW."tenantId" AND "sourceKind" = NEW."sourceKind" AND "sourceRef" = NEW."sourceRef"
           AND "sourceRevision" < NEW."sourceRevision" AND "reviewCode" IS DISTINCT FROM 'VOIDED'
         ORDER BY "sourceRevision" DESC LIMIT 1;
        IF FOUND AND corrected."issuer" = 'EXTERNAL_HANDOFF' AND corrected."status" IN ('EXTERNAL_CONFIRMED', 'REVIEWED')
           AND (OLD."firstApprovedByUserId" IS NULL OR OLD."firstApprovedByUserId" = NEW."reviewedByUserId") THEN
            RAISE EXCEPTION 'ERP_ROUTING_SECOND_APPROVER: this correction needs two approvers';
        END IF;
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: every change moves the version by one';
    END IF;
    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpCorrectionApprovalRule" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpCorrectionApprovalRule" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
ALTER TABLE "ErpCorrectionApprovalRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpCorrectionApprovalRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpCorrectionApprovalRule" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpCorrectionApprovalRule" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpCorrectionApprovalRule" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpCorrectionApprovalRule" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
