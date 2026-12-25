-- A held external source that a reviewer CONFIRMED may take its document's
-- reference afterwards, once.
--
-- A source routed to the external issuer and held for review (a late entry,
-- or an unresolved result) settled as REVIEWED, and REVIEWED was final, so the
-- document that issuer then wrote could never be named. The guard now admits
-- exactly one move of a settled binding: REVIEWED, CONFIRMED, EXTERNAL_HANDOFF,
-- with no reference, to the same row with a reference and the next version.
-- A voided binding, one ERP issues itself, a second reference and every other
-- column stay fixed. The review itself never carries a reference.
--
-- Function body only: no table changes, and no stored row is touched.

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
    -- The one move of a settled binding: a held external source a reviewer
    -- confirmed takes its document's reference, once, and nothing else moves.
    IF OLD."status" = 'REVIEWED' AND OLD."reviewCode" = 'CONFIRMED' AND OLD."issuer" = 'EXTERNAL_HANDOFF'
       AND OLD."externalDocumentRef" IS NULL AND NEW."externalDocumentRef" IS NOT NULL
       AND NEW."status" = OLD."status"
       AND NEW."holdCode" IS NOT DISTINCT FROM OLD."holdCode"
       AND NEW."reviewCode" IS NOT DISTINCT FROM OLD."reviewCode"
       AND NEW."reviewedByUserId" IS NOT DISTINCT FROM OLD."reviewedByUserId"
       AND NEW."reviewedAt" IS NOT DISTINCT FROM OLD."reviewedAt"
       AND NEW."firstApprovedByUserId" IS NOT DISTINCT FROM OLD."firstApprovedByUserId"
       AND NEW."firstApprovedAt" IS NOT DISTINCT FROM OLD."firstApprovedAt"
       AND NEW."version" = OLD."version" + 1 THEN
        RETURN NEW;
    END IF;
    IF OLD."status" IN ('EXTERNAL_CONFIRMED', 'REVIEWED') THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a settled binding is final';
    END IF;
    -- A review decides; it never carries a document reference itself.
    IF NEW."status" = 'REVIEWED' AND NEW."externalDocumentRef" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_SOURCE_FIXED: a review records no document reference';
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
