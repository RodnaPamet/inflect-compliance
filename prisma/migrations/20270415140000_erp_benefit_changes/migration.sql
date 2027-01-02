-- Changes НОИ is told of after it accepted a certificate (Inflect Business P32.1,
-- section II of annexes 9 and 10): recorded the day the employer learns of them,
-- and certified within three working days on a certificate of their own.

CREATE TABLE "ErpBenefitChange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "receivedOn" DATE NOT NULL,
    "dueOn" DATE NOT NULL,
    "benefitChangeDetails" TEXT NOT NULL,
    "changeHash" TEXT NOT NULL,
    "changeStatus" TEXT NOT NULL DEFAULT 'RECORDED',
    "recordedByUserId" TEXT NOT NULL,
    "withdrawnByUserId" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBenefitChange_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ErpBenefitChange_states" CHECK (
        "changeStatus" IN ('RECORDED', 'WITHDRAWN') AND "version" >= 1 AND "dueOn" >= "receivedOn"
        AND (("withdrawnAt" IS NULL) = ("withdrawnByUserId" IS NULL)) AND (("changeStatus" = 'WITHDRAWN') = ("withdrawnAt" IS NOT NULL)))
);
CREATE UNIQUE INDEX "ErpBenefitChange_tenantId_id_key" ON "ErpBenefitChange"("tenantId", "id");
CREATE UNIQUE INDEX "ErpBenefitChange_tenantId_commandId_key" ON "ErpBenefitChange"("tenantId", "commandId");
CREATE INDEX "ErpBenefitChange_tenantId_bookId_receivedOn_idx" ON "ErpBenefitChange"("tenantId", "bookId", "receivedOn");
CREATE INDEX "ErpBenefitChange_tenantId_employmentId_idx" ON "ErpBenefitChange"("tenantId", "employmentId");
CREATE INDEX "ErpBenefitChange_tenantId_documentId_idx" ON "ErpBenefitChange"("tenantId", "documentId");
ALTER TABLE "ErpBenefitChange" ADD CONSTRAINT "ErpBenefitChange_tenantId_bookId_fkey"
    FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpBenefitChange" ADD CONSTRAINT "ErpBenefitChange_tenantId_employmentId_fkey"
    FOREIGN KEY ("tenantId", "employmentId") REFERENCES "ErpEmployment"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpBenefitChange" ADD CONSTRAINT "ErpBenefitChange_tenantId_documentId_fkey"
    FOREIGN KEY ("tenantId", "documentId") REFERENCES "ErpSickDocument"("tenantId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpBenefitChange" ADD CONSTRAINT "ErpBenefitChange_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── A certificate about a change ──────────────────────────────────────────
ALTER TABLE "ErpNoiCertificate" ADD COLUMN "changeId" TEXT;
CREATE INDEX "ErpNoiCertificate_tenantId_changeId_idx" ON "ErpNoiCertificate"("tenantId", "changeId");
ALTER TABLE "ErpNoiCertificate" ADD CONSTRAINT "ErpNoiCertificate_tenantId_changeId_fkey"
    FOREIGN KEY ("tenantId", "changeId") REFERENCES "ErpBenefitChange"("tenantId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- One unsettled certificate for the paper, and one for each of its changes.
DROP INDEX "ErpNoiCertificate_one_unsettled";
CREATE UNIQUE INDEX "ErpNoiCertificate_one_unsettled" ON "ErpNoiCertificate" ("documentId")
    WHERE "changeId" IS NULL AND "certificateStatus" <> 'DISCARDED' AND "certificateResult" = 'PENDING';
CREATE UNIQUE INDEX "ErpNoiCertificate_change_one_unsettled" ON "ErpNoiCertificate" ("changeId")
    WHERE "certificateStatus" <> 'DISCARDED' AND "certificateResult" = 'PENDING';

-- The function of 20261226110000, with the change's own rules added: everything else is word for word what it was.
CREATE OR REPLACE FUNCTION erp_noi_certificate_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['certificateStatus', 'submittedByUserId', 'submittedAt', 'decidedByUserId', 'decidedAt', 'discardCode', 'acceptedWarnings',
                           'certificateResult', 'resultCodes', 'acceptedReference', 'resultAt', 'refileDueDay', 'version'];
    result_only text[] := ARRAY['certificateResult', 'resultCodes', 'acceptedReference', 'resultAt', 'refileDueDay', 'version'];
    d record;
    standing record;
    c record;
    t record;
    last_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "tenantId", "bookId", "employmentId", "documentKind", "documentStatus" INTO d FROM "ErpSickDocument" WHERE "id" = NEW."documentId" FOR SHARE;
        IF NOT FOUND OR d."tenantId" <> NEW."tenantId" OR d."bookId" <> NEW."bookId" OR d."employmentId" <> NEW."employmentId"
           OR (d."documentKind" = 'SICK_NOTE') <> (NEW."annex" = 'ANNEX_9') THEN
            RAISE EXCEPTION 'ERP_BENEFIT_CROSS_TENANT: the document is not of this employment, or takes another annex';
        END IF;
        SELECT COALESCE(max("sequence"), 0) INTO last_number FROM "ErpNoiCertificate" WHERE "documentId" = NEW."documentId";
        IF NEW."sequence" <> last_number + 1 OR NEW."certificateStatus" <> 'DRAFT' OR NEW."certificateResult" <> 'PENDING' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a certificate starts as a draft, and a document''s are numbered in order';
        END IF;
        IF NEW."recordCode" <> 'DELETE' AND d."documentStatus" <> 'RECORDED' THEN
            RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: a document on hold or withdrawn is certified by nothing but a deletion';
        END IF;
        SELECT "id", "recordCode" INTO standing FROM "ErpNoiCertificate"
          WHERE "documentId" = NEW."documentId" AND "changeId" IS NULL AND "certificateResult" = 'ACCEPTED' ORDER BY "sequence" DESC LIMIT 1;
        IF NEW."changeId" IS NOT NULL THEN
            SELECT "documentId", "changeStatus" INTO c FROM "ErpBenefitChange" WHERE "id" = NEW."changeId" AND "tenantId" = NEW."tenantId" FOR SHARE;
            IF NOT FOUND OR c."documentId" <> NEW."documentId" OR c."changeStatus" <> 'RECORDED' THEN
                RAISE EXCEPTION 'ERP_BENEFIT_STEP: the change is of another document, or was withdrawn';
            END IF;
            IF NEW."recordCode" <> 'PRESENT' OR standing."id" IS NULL OR standing."recordCode" = 'DELETE' THEN
                RAISE EXCEPTION 'ERP_BENEFIT_RECORD_CODE: a change is presented once НОИ has accepted the certificate it is about';
            END IF;
            IF EXISTS (SELECT 1 FROM "ErpNoiCertificate" WHERE "changeId" = NEW."changeId" AND "certificateResult" = 'ACCEPTED') THEN
                RAISE EXCEPTION 'ERP_BENEFIT_RECORD_CODE: a change is presented once';
            END IF;
            RETURN NEW;
        END IF;
        IF (standing."id" IS NULL OR standing."recordCode" = 'DELETE') <> (NEW."recordCode" = 'PRESENT')
           OR (NEW."recordCode" <> 'PRESENT' AND NEW."aboutCertificateId" IS DISTINCT FROM standing."id") THEN
            RAISE EXCEPTION 'ERP_BENEFIT_RECORD_CODE: a certificate is presented once, and only an accepted one is corrected or deleted';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['certificatePayload']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: what a certificate says is never changed';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BENEFIT_VERSION: a certificate moves one version at a time';
    END IF;
    IF NEW."certificateResult" <> OLD."certificateResult" THEN
        IF OLD."certificateResult" <> 'PENDING' OR (to_jsonb(NEW) - result_only) IS DISTINCT FROM (to_jsonb(OLD) - result_only) THEN
            RAISE EXCEPTION 'ERP_BENEFIT_FIXED: an answer is written once';
        END IF;
        SELECT "attemptStatus", "incomingNumber" INTO t FROM "ErpDeclarationAttempt" WHERE "certificateId" = NEW."id" ORDER BY "attemptNo" DESC LIMIT 1;
        IF NOT FOUND
           OR (NEW."certificateResult" = 'ACCEPTED' AND (t."attemptStatus" <> 'ACCEPTED' OR NEW."acceptedReference" IS DISTINCT FROM t."incomingNumber"))
           OR (NEW."certificateResult" = 'RETURNED' AND t."attemptStatus" <> 'REJECTED') THEN
            RAISE EXCEPTION 'ERP_BENEFIT_NOT_DECIDED: a certificate''s result comes from the decision on its filing';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT ((OLD."certificateStatus" = 'DRAFT' AND NEW."certificateStatus" IN ('PENDING_APPROVAL', 'DISCARDED'))
         OR (OLD."certificateStatus" = 'PENDING_APPROVAL' AND NEW."certificateStatus" IN ('APPROVED', 'DISCARDED'))
         OR (OLD."certificateStatus" = 'APPROVED' AND OLD."certificateResult" = 'PENDING' AND NEW."certificateStatus" = 'DISCARDED'))
       OR NEW."resultCodes" IS DISTINCT FROM OLD."resultCodes" THEN
        RAISE EXCEPTION 'ERP_BENEFIT_STEP: a certificate does not move from % to %', OLD."certificateStatus", NEW."certificateStatus";
    END IF;
    IF OLD."submittedAt" IS NOT NULL AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR (NEW."certificateStatus" <> 'APPROVED' AND NEW."acceptedWarnings" IS DISTINCT FROM OLD."acceptedWarnings") THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."certificateStatus" = 'APPROVED' AND NEW."recordCode" <> 'DELETE' AND NOT EXISTS (
        SELECT 1 FROM "ErpSickDocument" WHERE "id" = NEW."documentId" AND "documentStatus" = 'RECORDED') THEN
        RAISE EXCEPTION 'ERP_BENEFIT_DOCUMENT_NOT_VALID: the document is on hold or withdrawn';
    END IF;
    IF OLD."certificateStatus" = 'APPROVED' AND EXISTS (
        SELECT 1 FROM "ErpDeclarationAttempt" WHERE "certificateId" = NEW."id" AND "attemptStatus" <> 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_BENEFIT_ATTEMPT_OPEN: an attempt to file this was made';
    END IF;
    RETURN NEW;
END;
$$;

-- ─── Changes ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_benefit_change_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['changeStatus', 'withdrawnByUserId', 'withdrawnAt', 'version'];
    d record;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "bookId", "employmentId", "documentStatus", "presentedOn" INTO d FROM "ErpSickDocument"
          WHERE "id" = NEW."documentId" AND "tenantId" = NEW."tenantId" FOR SHARE;
        IF NOT FOUND OR d."bookId" <> NEW."bookId" OR d."employmentId" <> NEW."employmentId" THEN
            RAISE EXCEPTION 'ERP_BENEFIT_CROSS_TENANT: the document is not of this employment';
        END IF;
        IF d."documentStatus" <> 'RECORDED' OR NEW."changeStatus" <> 'RECORDED' OR NEW."version" <> 1 OR NEW."receivedOn" < d."presentedOn" THEN
            RAISE EXCEPTION 'ERP_BENEFIT_STEP: a change is recorded for a paper that stands, on or after the day it was handed over';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['benefitChangeDetails']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_BENEFIT_FIXED: what was recorded of a change is never rewritten';
    END IF;
    IF OLD."changeStatus" <> 'RECORDED' OR NEW."changeStatus" <> 'WITHDRAWN' OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BENEFIT_STEP: a change is withdrawn once';
    END IF;
    IF EXISTS (SELECT 1 FROM "ErpNoiCertificate" WHERE "changeId" = NEW."id" AND "certificateStatus" <> 'DISCARDED' AND "certificateResult" <> 'RETURNED') THEN
        RAISE EXCEPTION 'ERP_BENEFIT_STEP: a change with an open or an accepted certificate is not withdrawn';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_benefit_change_guard BEFORE INSERT OR UPDATE ON "ErpBenefitChange" FOR EACH ROW EXECUTE FUNCTION erp_benefit_change_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpBenefitChange" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpBenefitChange" FROM app_user;
        GRANT UPDATE ("changeStatus", "withdrawnByUserId", "withdrawnAt", "version") ON "ErpBenefitChange" TO app_user;
    END IF;
END
$$;

ALTER TABLE "ErpBenefitChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpBenefitChange" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpBenefitChange" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpBenefitChange" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpBenefitChange" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpBenefitChange" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
