-- F4 step 1: a data subject request names any kind of person.
--
-- Before this, a request named only an account (`userId`). A former employee
-- on the payroll or a customer's contact in CRM, who never signed in, could
-- not be its subject, so their requests were kept outside the product.
--
-- ACCOUNT is every existing row, and reaches every workspace the account
-- belongs to, as before. EMPLOYEE and CRM_CONTACT belong to the one workspace
-- that recorded them.

SET lock_timeout = '5s';

CREATE TYPE "DataSubjectKind" AS ENUM ('ACCOUNT', 'EMPLOYEE', 'CRM_CONTACT');

ALTER TABLE "DataSubjectRequest"
    ADD COLUMN "subjectKind" "DataSubjectKind" NOT NULL DEFAULT 'ACCOUNT',
    ADD COLUMN "employeeId" TEXT,
    ADD COLUMN "crmPersonId" TEXT;

ALTER TABLE "DataSubjectRequest"
    ADD CONSTRAINT "DataSubjectRequest_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "DataSubjectRequest_employeeId_idx" ON "DataSubjectRequest"("employeeId");
CREATE INDEX "DataSubjectRequest_recordedInTenantId_subjectKind_idx"
    ON "DataSubjectRequest"("recordedInTenantId", "subjectKind");

-- Each kind names its own subject and no other. The ids may be NULL later:
-- an erasure unlinks an account, a deleted employee record unlinks itself.
ALTER TABLE "DataSubjectRequest" ADD CONSTRAINT "DataSubjectRequest_subject_shape" CHECK (
    ("subjectKind" = 'ACCOUNT'
        AND "employeeId" IS NULL AND "crmPersonId" IS NULL)
    OR ("subjectKind" = 'EMPLOYEE'
        AND "userId" IS NULL AND "crmPersonId" IS NULL AND "recordedInTenantId" IS NOT NULL)
    OR ("subjectKind" = 'CRM_CONTACT'
        AND "userId" IS NULL AND "employeeId" IS NULL AND "recordedInTenantId" IS NOT NULL)
);

-- The subject is fixed when the request is recorded. An id may only go to
-- NULL (the foreign key's SET NULL, the erasure's unlink), never to another
-- person. An employee is one of the recording workspace's own.
CREATE OR REPLACE FUNCTION dsar_subject_fixed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."employeeId" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "Employee" e
            WHERE e."id" = NEW."employeeId" AND e."tenantId" = NEW."recordedInTenantId"
        ) THEN
            RAISE EXCEPTION 'DSAR_SUBJECT_NOT_OF_THIS_WORKSPACE: the employee is not of the recording workspace';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."subjectKind" IS DISTINCT FROM OLD."subjectKind"
       OR (NEW."recordedInTenantId" IS DISTINCT FROM OLD."recordedInTenantId" AND OLD."subjectKind" <> 'ACCOUNT')
       OR (NEW."userId" IS DISTINCT FROM OLD."userId" AND NEW."userId" IS NOT NULL)
       OR (NEW."employeeId" IS DISTINCT FROM OLD."employeeId" AND NEW."employeeId" IS NOT NULL)
       OR NEW."crmPersonId" IS DISTINCT FROM OLD."crmPersonId" THEN
        RAISE EXCEPTION 'DSAR_SUBJECT_FIXED: a data subject request keeps the subject it was recorded for';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER dsar_subject_fixed
    BEFORE INSERT OR UPDATE ON "DataSubjectRequest"
    FOR EACH ROW EXECUTE FUNCTION dsar_subject_fixed();

-- A workspace sees an ACCOUNT request as before (20261222110000), and an
-- EMPLOYEE or CRM_CONTACT request it recorded itself. The same statement as
-- scopedToTenantMembers() in dsar-register.ts.
DROP POLICY IF EXISTS tenant_isolation ON "DataSubjectRequest";
CREATE POLICY tenant_isolation ON "DataSubjectRequest"
    USING (
        (
            "DataSubjectRequest"."subjectKind" <> 'ACCOUNT'
            AND "DataSubjectRequest"."recordedInTenantId" = current_setting('app.tenant_id', true)::text
        )
        OR EXISTS (
            SELECT 1 FROM "TenantMembership" m
            WHERE m."userId"   = "DataSubjectRequest"."userId"
              AND m."tenantId" = current_setting('app.tenant_id', true)::text
              AND m."status"   = 'ACTIVE'
              AND (
                  m."acceptedAt" IS NOT NULL
                  OR "DataSubjectRequest"."recordedInTenantId" = m."tenantId"
              )
        )
    )
    WITH CHECK (
        (
            "DataSubjectRequest"."subjectKind" <> 'ACCOUNT'
            AND "DataSubjectRequest"."recordedInTenantId" = current_setting('app.tenant_id', true)::text
        )
        OR EXISTS (
            SELECT 1 FROM "TenantMembership" m
            WHERE m."userId"   = "DataSubjectRequest"."userId"
              AND m."tenantId" = current_setting('app.tenant_id', true)::text
              AND m."status"   = 'ACTIVE'
              AND (
                  m."acceptedAt" IS NOT NULL
                  OR "DataSubjectRequest"."recordedInTenantId" = m."tenantId"
              )
        )
    );

RESET lock_timeout;
