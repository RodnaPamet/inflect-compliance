-- Infleqt Audit 4Ug (#6450; owner decisions 124-127): three request fields an
-- audit firm names once, each filled on a request from the field's own list.
-- The definitions are the organization's; each request holds up to three
-- value ids, checked against its own firm and slot.

-- IF NOT EXISTS: re-runnable if a later statement fails (#2746).
ALTER TYPE "OrgAuditAction" ADD VALUE IF NOT EXISTS 'ORG_REQUEST_FIELDS_CHANGED';

CREATE TABLE "AuditFirmRequestField" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "fieldName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditFirmRequestField_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditFirmRequestFieldValue" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "valueLabel" TEXT NOT NULL,
    "labelKey" TEXT NOT NULL,
    "retiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuditFirmRequestFieldValue_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AuditEvidenceRequest" ADD COLUMN     "firmFieldValue1Id" TEXT,
ADD COLUMN     "firmFieldValue2Id" TEXT,
ADD COLUMN     "firmFieldValue3Id" TEXT;

CREATE UNIQUE INDEX "AuditFirmRequestField_organizationId_slot_key" ON "AuditFirmRequestField"("organizationId", "slot");

CREATE INDEX "AuditFirmRequestFieldValue_organizationId_fieldId_idx" ON "AuditFirmRequestFieldValue"("organizationId", "fieldId");

CREATE INDEX "AuditFirmRequestFieldValue_fieldId_idx" ON "AuditFirmRequestFieldValue"("fieldId");

CREATE INDEX "AuditEvidenceRequest_tenantId_firmFieldValue1Id_idx" ON "AuditEvidenceRequest"("tenantId", "firmFieldValue1Id");

CREATE INDEX "AuditEvidenceRequest_tenantId_firmFieldValue2Id_idx" ON "AuditEvidenceRequest"("tenantId", "firmFieldValue2Id");

CREATE INDEX "AuditEvidenceRequest_tenantId_firmFieldValue3Id_idx" ON "AuditEvidenceRequest"("tenantId", "firmFieldValue3Id");

ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_firmFieldValue1Id_fkey" FOREIGN KEY ("firmFieldValue1Id") REFERENCES "AuditFirmRequestFieldValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_firmFieldValue2Id_fkey" FOREIGN KEY ("firmFieldValue2Id") REFERENCES "AuditFirmRequestFieldValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_firmFieldValue3Id_fkey" FOREIGN KEY ("firmFieldValue3Id") REFERENCES "AuditFirmRequestFieldValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditFirmRequestField" ADD CONSTRAINT "AuditFirmRequestField_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditFirmRequestFieldValue" ADD CONSTRAINT "AuditFirmRequestFieldValue_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditFirmRequestFieldValue" ADD CONSTRAINT "AuditFirmRequestFieldValue_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "AuditFirmRequestField"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AuditFirmRequestField" ADD CONSTRAINT "AuditFirmRequestField_slot_range"
    CHECK ("slot" BETWEEN 1 AND 3);
ALTER TABLE "AuditFirmRequestField" ADD CONSTRAINT "AuditFirmRequestField_name_present"
    CHECK ("fieldName" IS NULL OR length(btrim("fieldName")) > 0);
ALTER TABLE "AuditFirmRequestFieldValue" ADD CONSTRAINT "AuditFirmRequestFieldValue_label_present"
    CHECK (length(btrim("valueLabel")) > 0 AND "labelKey" = lower(btrim("valueLabel")));

-- One live value per label (any case) on a field; a retired one may share it.
CREATE UNIQUE INDEX "AuditFirmRequestFieldValue_live_label_key"
    ON "AuditFirmRequestFieldValue"("fieldId", "labelKey") WHERE "retiredAt" IS NULL;

-- A value belongs to its field's organization, and stays on its field.
CREATE OR REPLACE FUNCTION audit_firm_request_field_value_shape() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW."fieldId" IS DISTINCT FROM OLD."fieldId"
                             OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId") THEN
        RAISE EXCEPTION 'FIRM_FIELD_VALUE_MOVED: a value stays on its field';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "AuditFirmRequestField" f
                    WHERE f.id = NEW."fieldId" AND f."organizationId" = NEW."organizationId") THEN
        RAISE EXCEPTION 'FIRM_FIELD_VALUE_ORGANIZATION: a value is its field''s organization''s';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_firm_request_field_value_shape ON "AuditFirmRequestFieldValue";
CREATE TRIGGER audit_firm_request_field_value_shape
    BEFORE INSERT OR UPDATE ON "AuditFirmRequestFieldValue"
    FOR EACH ROW EXECUTE FUNCTION audit_firm_request_field_value_shape();

-- A request's value in slot N is a value of its firm's field N. SECURITY
-- DEFINER: the definitions are the organization's, and the workspace's own
-- session is not a member of it. A value is checked only when the column
-- changes, so a value retired since it was set stays; a newly set one must be
-- live.
CREATE OR REPLACE FUNCTION audit_evidence_request_firm_field_values() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    firm text;
    ids text[] := ARRAY[NEW."firmFieldValue1Id", NEW."firmFieldValue2Id", NEW."firmFieldValue3Id"];
    old_ids text[] := CASE WHEN TG_OP = 'UPDATE'
        THEN ARRAY[OLD."firmFieldValue1Id", OLD."firmFieldValue2Id", OLD."firmFieldValue3Id"]
        ELSE ARRAY[NULL, NULL, NULL]::text[] END;
    i int;
BEGIN
    FOR i IN 1..3 LOOP
        IF ids[i] IS NOT NULL AND ids[i] IS DISTINCT FROM old_ids[i] THEN
            IF firm IS NULL THEN
                SELECT t."organizationId" INTO firm FROM "Tenant" t WHERE t.id = NEW."tenantId";
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM "AuditFirmRequestFieldValue" v
                  JOIN "AuditFirmRequestField" f ON f.id = v."fieldId"
                 WHERE v.id = ids[i] AND f.slot = i AND v."retiredAt" IS NULL
                   AND firm IS NOT NULL AND v."organizationId" = firm
            ) THEN
                RAISE EXCEPTION 'FIRM_FIELD_VALUE_MISMATCH: slot % takes a live value of this firm''s field %', i, i;
            END IF;
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_evidence_request_firm_field_values ON "AuditEvidenceRequest";
CREATE TRIGGER audit_evidence_request_firm_field_values
    BEFORE INSERT OR UPDATE OF "firmFieldValue1Id", "firmFieldValue2Id", "firmFieldValue3Id" ON "AuditEvidenceRequest"
    FOR EACH ROW EXECUTE FUNCTION audit_evidence_request_firm_field_values();

-- Organization-scoped, as the other org tables: written and read through the
-- global client by the firm's usecases; a workspace's session reads them only
-- through the service that filters by the workspace's own firm.
