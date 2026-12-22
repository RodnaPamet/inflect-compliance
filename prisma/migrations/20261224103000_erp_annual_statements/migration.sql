-- Inflect Business P18.3: reporting profiles, comparatives, statement sets,
-- signatures and publication packages.
--
-- Additive: new tables only. FORWARD-ONLY: a rollback of the application
-- leaves them unread. Statuses are text held by CHECKs.

CREATE TABLE "ErpReportingProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "framework" TEXT NOT NULL,
    "entitySize" TEXT NOT NULL,
    "auditRequired" BOOLEAN NOT NULL,
    "activityStatus" TEXT NOT NULL,
    "groupPosition" TEXT NOT NULL,
    "componentsJson" JSONB NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "profileStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "preparedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpReportingProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStatementMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "accountCode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "cashFlowLine" TEXT,
    "equityColumn" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStatementMapping_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStatementComparative" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "sourceCurrency" TEXT NOT NULL,
    "linesJson" JSONB NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "comparativeStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "preparedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "decidedAt" TIMESTAMP(3),
    "closedCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStatementComparative_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStatementSet" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "statementBasis" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "profileHash" TEXT NOT NULL,
    "closeRunIds" TEXT[],
    "inputHash" TEXT NOT NULL,
    "statementsJson" JSONB NOT NULL,
    "comparativesJson" JSONB NOT NULL,
    "bridgeJson" JSONB NOT NULL,
    "unmappedJson" JSONB NOT NULL,
    "checksJson" JSONB NOT NULL,
    "differencesJson" JSONB NOT NULL,
    "priorSetId" TEXT,
    "blockerCount" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "setStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAlone" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMP(3),
    "correctionRequiredAt" TIMESTAMP(3),
    "correctionReopeningId" TEXT,
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStatementSet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpStatementSignature" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "signerRole" TEXT NOT NULL,
    "setContentHash" TEXT NOT NULL,
    "signedOn" DATE NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "evidenceSha256" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpStatementSignature_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPublicationPackage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "setId" TEXT NOT NULL,
    "packageNo" INTEGER NOT NULL,
    "manifestJson" JSONB NOT NULL,
    "manifestHash" TEXT NOT NULL,
    "packageStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "preparedByUserId" TEXT NOT NULL,
    "externalReference" TEXT,
    "filedOn" DATE,
    "filedByUserId" TEXT,
    "closedCode" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPublicationPackage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErpReportingProfile_tenantId_commandId_key" ON "ErpReportingProfile"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpReportingProfile_tenantId_bookId_fiscalYear_revision_key" ON "ErpReportingProfile"("tenantId", "bookId", "fiscalYear", "revision");

CREATE UNIQUE INDEX "ErpStatementMapping_tenantId_bookId_accountCode_revision_key" ON "ErpStatementMapping"("tenantId", "bookId", "accountCode", "revision");

CREATE UNIQUE INDEX "ErpStatementComparative_tenantId_commandId_key" ON "ErpStatementComparative"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpStatementComparative_tenantId_bookId_fiscalYear_revision_key" ON "ErpStatementComparative"("tenantId", "bookId", "fiscalYear", "revision");

CREATE INDEX "ErpStatementSet_tenantId_bookId_setStatus_idx" ON "ErpStatementSet"("tenantId", "bookId", "setStatus");

CREATE UNIQUE INDEX "ErpStatementSet_tenantId_commandId_key" ON "ErpStatementSet"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpStatementSet_tenantId_bookId_fiscalYear_revision_key" ON "ErpStatementSet"("tenantId", "bookId", "fiscalYear", "revision");

CREATE INDEX "ErpStatementSignature_tenantId_idx" ON "ErpStatementSignature"("tenantId");

CREATE UNIQUE INDEX "ErpStatementSignature_setId_signerRole_key" ON "ErpStatementSignature"("setId", "signerRole");

CREATE INDEX "ErpPublicationPackage_setId_idx" ON "ErpPublicationPackage"("setId");

CREATE UNIQUE INDEX "ErpPublicationPackage_tenantId_commandId_key" ON "ErpPublicationPackage"("tenantId", "commandId");

CREATE UNIQUE INDEX "ErpPublicationPackage_tenantId_bookId_fiscalYear_packageNo_key" ON "ErpPublicationPackage"("tenantId", "bookId", "fiscalYear", "packageNo");

ALTER TABLE "ErpReportingProfile" ADD CONSTRAINT "ErpReportingProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStatementMapping" ADD CONSTRAINT "ErpStatementMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStatementSignature" ADD CONSTRAINT "ErpStatementSignature_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpStatementSignature" ADD CONSTRAINT "ErpStatementSignature_setId_fkey" FOREIGN KEY ("setId") REFERENCES "ErpStatementSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_setId_fkey" FOREIGN KEY ("setId") REFERENCES "ErpStatementSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpReportingProfile" ADD CONSTRAINT "ErpReportingProfile_shape" CHECK ("framework" IN ('NAS','IFRS') AND "entitySize" IN ('MICRO','SMALL','MEDIUM','LARGE') AND "activityStatus" IN ('ACTIVE','NO_ACTIVITY') AND "groupPosition" IN ('NONE','PARENT','SUBSIDIARY') AND "profileStatus" IN ('PROPOSED','APPROVED','REJECTED','SUPERSEDED') AND "fiscalYear" BETWEEN 2000 AND 2100 AND "revision" >= 1);
ALTER TABLE "ErpReportingProfile" ADD CONSTRAINT "ErpReportingProfile_decided" CHECK (("profileStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpReportingProfile" ADD CONSTRAINT "ErpReportingProfile_two_people" CHECK (("profileStatus" NOT IN ('APPROVED','SUPERSEDED') OR "decidedByUserId" IS NOT NULL) AND "approvedAlone" = COALESCE("profileStatus" IN ('APPROVED','SUPERSEDED') AND "decidedByUserId" = "preparedByUserId", false));
ALTER TABLE "ErpStatementMapping" ADD CONSTRAINT "ErpStatementMapping_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_shape" CHECK ("sourceCurrency" IN ('BGN','EUR') AND "comparativeStatus" IN ('PROPOSED','APPROVED','REJECTED','SUPERSEDED') AND "fiscalYear" BETWEEN 2000 AND 2100 AND "revision" >= 1);
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_decided" CHECK (("comparativeStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_two_people" CHECK (("comparativeStatus" NOT IN ('APPROVED','SUPERSEDED') OR "decidedByUserId" IS NOT NULL) AND "approvedAlone" = COALESCE("comparativeStatus" IN ('APPROVED','SUPERSEDED') AND "decidedByUserId" = "preparedByUserId", false));
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_shape" CHECK ("statementBasis" IN ('PROVISIONAL','FINAL') AND "framework" IN ('NAS','IFRS') AND "setStatus" IN ('DRAFT','PENDING_APPROVAL','APPROVED','INVALIDATED','RETURNED','WITHDRAWN','SUPERSEDED') AND "blockerCount" >= 0 AND "revision" >= 1);
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_approved" CHECK (("setStatus" IN ('APPROVED','SUPERSEDED')) = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_clean" CHECK ("setStatus" NOT IN ('PENDING_APPROVAL','APPROVED','SUPERSEDED') OR "blockerCount" = 0);
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_two_people" CHECK ("approvedAlone" = COALESCE("approvedByUserId" IN ("preparedByUserId", "submittedByUserId"), false));
ALTER TABLE "ErpStatementSignature" ADD CONSTRAINT "ErpStatementSignature_shape" CHECK ("signerRole" IN ('PREPARER','MANAGER','AUDITOR'));
ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_shape" CHECK ("packageStatus" IN ('PREPARED','FILED','WITHDRAWN') AND "packageNo" >= 1);
ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_filed" CHECK (("packageStatus" = 'FILED') = ("externalReference" IS NOT NULL AND "filedOn" IS NOT NULL AND "filedByUserId" IS NOT NULL));

-- ─── Guards ────────────────────────────────────────────────────────────────
-- Each function is SECURITY INVOKER and reads rows of the same workspace, so
-- `app_user` and the owning role are held to the same rule. None refuses a
-- DELETE: the application has no grant for one, and the workspace purge needs it.

-- A record one person both prepared and approved needs the book's owner to
-- have allowed it (see the fixed-asset migration).
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpReportingProfile" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpStatementComparative" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();
CREATE TRIGGER erp_close_one_person_guard BEFORE INSERT OR UPDATE ON "ErpStatementSet" FOR EACH ROW EXECUTE FUNCTION erp_close_one_person_guard();

-- A profile and a comparative are decided once, then only superseded.
CREATE OR REPLACE FUNCTION erp_reporting_profile_guard() RETURNS trigger AS $$
DECLARE
    moving text[] := ARRAY['profileStatus', 'decidedByUserId', 'approvedAlone', 'decidedAt', 'closedCode', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."profileStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_REPORTING_PROFILE_START: A reporting profile starts as a proposal.';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_REPORTING_PROFILE_FROZEN: A reporting profile is never rewritten. Propose a new one.';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_REPORTING_PROFILE_VERSION: Every change moves the version by one.';
    END IF;
    IF NOT ((OLD."profileStatus" = 'PROPOSED' AND NEW."profileStatus" IN ('APPROVED', 'REJECTED'))
        OR (OLD."profileStatus" = 'APPROVED' AND NEW."profileStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_REPORTING_PROFILE_STEP: A reporting profile is decided once.';
    END IF;
    IF OLD."profileStatus" = 'APPROVED'
        AND (NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId" OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt") THEN
        RAISE EXCEPTION 'ERP_REPORTING_PROFILE_DECISION: Who approved a reporting profile, and when, never changes.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_reporting_profile_guard BEFORE INSERT OR UPDATE ON "ErpReportingProfile"
    FOR EACH ROW EXECUTE FUNCTION erp_reporting_profile_guard();

CREATE OR REPLACE FUNCTION erp_statement_comparative_guard() RETURNS trigger AS $$
DECLARE
    moving text[] := ARRAY['comparativeStatus', 'decidedByUserId', 'approvedAlone', 'decidedAt', 'closedCode', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."comparativeStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_STATEMENT_COMPARATIVE_START: Comparative figures start as a proposal.';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_STATEMENT_COMPARATIVE_FROZEN: Figures as filed are never rewritten. Propose a new revision.';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_STATEMENT_COMPARATIVE_VERSION: Every change moves the version by one.';
    END IF;
    IF NOT ((OLD."comparativeStatus" = 'PROPOSED' AND NEW."comparativeStatus" IN ('APPROVED', 'REJECTED'))
        OR (OLD."comparativeStatus" = 'APPROVED' AND NEW."comparativeStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_STATEMENT_COMPARATIVE_STEP: Comparative figures are decided once.';
    END IF;
    IF OLD."comparativeStatus" = 'APPROVED'
        AND (NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId" OR NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt") THEN
        RAISE EXCEPTION 'ERP_STATEMENT_COMPARATIVE_DECISION: Who approved comparative figures, and when, never changes.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_statement_comparative_guard BEFORE INSERT OR UPDATE ON "ErpStatementComparative"
    FOR EACH ROW EXECUTE FUNCTION erp_statement_comparative_guard();

-- A mapping is a numbered history, written once.
CREATE OR REPLACE FUNCTION erp_statement_mapping_guard() RETURNS trigger AS $$
DECLARE
    latest integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_STATEMENT_MAPPING_WRITTEN_ONCE: A statement mapping is written once. Add a new revision.';
    END IF;
    SELECT COALESCE(MAX(m."revision"), 0) INTO latest FROM "ErpStatementMapping" m
        WHERE m."tenantId" = NEW."tenantId" AND m."bookId" = NEW."bookId" AND m."accountCode" = NEW."accountCode";
    IF NEW."revision" <> latest + 1 THEN
        RAISE EXCEPTION 'ERP_STATEMENT_MAPPING_REVISION: A mapping revision follows the one before it.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_statement_mapping_guard BEFORE INSERT OR UPDATE ON "ErpStatementMapping"
    FOR EACH ROW EXECUTE FUNCTION erp_statement_mapping_guard();

-- A statement set's figures are frozen when it is prepared. Only its status
-- moves, along one graph; an approved set is kept, marked at most once for
-- correction, and leaves only by being superseded.
CREATE OR REPLACE FUNCTION erp_statement_set_guard() RETURNS trigger AS $$
DECLARE
    moving text[] := ARRAY['setStatus', 'submittedByUserId', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt',
        'correctionRequiredAt', 'correctionReopeningId', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."setStatus" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."submittedByUserId" IS NOT NULL
            OR NEW."correctionRequiredAt" IS NOT NULL OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_STATEMENT_SET_START: A statement set starts as a draft.';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_FROZEN: The figures of a statement set never change. Prepare a new revision.';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_VERSION: Every change moves the version by one.';
    END IF;
    IF OLD."setStatus" = NEW."setStatus" THEN
        IF NOT (OLD."setStatus" = 'APPROVED' AND OLD."correctionRequiredAt" IS NULL AND NEW."correctionRequiredAt" IS NOT NULL) THEN
            RAISE EXCEPTION 'ERP_STATEMENT_SET_STEP: This is not a step a statement set takes.';
        END IF;
    ELSIF NOT ((OLD."setStatus" = 'DRAFT' AND NEW."setStatus" IN ('PENDING_APPROVAL', 'INVALIDATED', 'WITHDRAWN'))
        OR (OLD."setStatus" = 'PENDING_APPROVAL' AND NEW."setStatus" IN ('APPROVED', 'RETURNED', 'INVALIDATED', 'WITHDRAWN'))
        OR (OLD."setStatus" = 'APPROVED' AND NEW."setStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_STEP: This is not a step a statement set takes.';
    END IF;
    IF (NEW."setStatus" IN ('PENDING_APPROVAL', 'APPROVED')) AND (NEW."submittedByUserId" IS NULL OR NEW."submittedAt" IS NULL) THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_SUBMITTED: A statement set is submitted by a named person before it is approved.';
    END IF;
    IF (OLD."submittedByUserId" IS NOT NULL AND (NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId" OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt"))
        OR (OLD."approvedByUserId" IS NOT NULL AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId" OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt"))
        OR (OLD."correctionRequiredAt" IS NOT NULL AND (NEW."correctionRequiredAt" IS DISTINCT FROM OLD."correctionRequiredAt" OR NEW."correctionReopeningId" IS DISTINCT FROM OLD."correctionReopeningId")) THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_RECORDED: A recorded step is never rewritten.';
    END IF;
    IF NEW."correctionRequiredAt" IS NOT NULL AND NEW."setStatus" NOT IN ('APPROVED', 'SUPERSEDED') THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_CORRECTION: Only an approved statement set is marked for correction.';
    END IF;
    IF (NEW."setStatus" IN ('INVALIDATED', 'RETURNED', 'WITHDRAWN', 'SUPERSEDED')) <> (NEW."closedCode" IS NOT NULL AND NEW."closedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SET_CLOSED: A closed statement set names why and when.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_statement_set_guard BEFORE INSERT OR UPDATE ON "ErpStatementSet"
    FOR EACH ROW EXECUTE FUNCTION erp_statement_set_guard();

-- A signature is recorded once, about exactly the approved final figures.
CREATE OR REPLACE FUNCTION erp_statement_signature_guard() RETURNS trigger AS $$
DECLARE
    s RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SIGNATURE_WRITTEN_ONCE: A recorded signature is never rewritten.';
    END IF;
    SELECT "setStatus", "statementBasis", "contentHash", "correctionRequiredAt" INTO s
        FROM "ErpStatementSet" WHERE "id" = NEW."setId" AND "tenantId" = NEW."tenantId" FOR SHARE;
    IF NOT FOUND OR s."setStatus" <> 'APPROVED' OR s."statementBasis" <> 'FINAL' OR s."correctionRequiredAt" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SIGNATURE_SET: Only approved final statements that need no correction are signed.';
    END IF;
    IF NEW."setContentHash" <> s."contentHash" THEN
        RAISE EXCEPTION 'ERP_STATEMENT_SIGNATURE_HASH: A signature names the exact figures signed.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_statement_signature_guard BEFORE INSERT OR UPDATE ON "ErpStatementSignature"
    FOR EACH ROW EXECUTE FUNCTION erp_statement_signature_guard();

-- A publication package is made only of approved, signed final statements;
-- what it lists is frozen, and it is filed or withdrawn once.
CREATE OR REPLACE FUNCTION erp_publication_package_guard() RETURNS trigger AS $$
DECLARE
    moving text[] := ARRAY['packageStatus', 'externalReference', 'filedOn', 'filedByUserId', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
    s RECORD;
    signed text[];
    audited boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."packageStatus" <> 'PREPARED' OR NEW."version" <> 1 OR NEW."closedCode" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_START: A publication package starts as prepared.';
        END IF;
        SELECT "setStatus", "statementBasis", "correctionRequiredAt", "bookId", "fiscalYear", "profileId" INTO s
            FROM "ErpStatementSet" WHERE "id" = NEW."setId" AND "tenantId" = NEW."tenantId" FOR SHARE;
        IF NOT FOUND OR s."setStatus" <> 'APPROVED' OR s."statementBasis" <> 'FINAL' OR s."correctionRequiredAt" IS NOT NULL
            OR s."bookId" <> NEW."bookId" OR s."fiscalYear" <> NEW."fiscalYear" THEN
            RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_SET: Only approved final statements that need no correction are published.';
        END IF;
        SELECT COALESCE(array_agg(g."signerRole"), ARRAY[]::text[]) INTO signed FROM "ErpStatementSignature" g WHERE g."setId" = NEW."setId";
        SELECT p."auditRequired" INTO audited FROM "ErpReportingProfile" p WHERE p."id" = s."profileId" AND p."tenantId" = NEW."tenantId";
        IF NOT (signed @> ARRAY['PREPARER', 'MANAGER']) OR (COALESCE(audited, true) AND NOT ('AUDITOR' = ANY (signed))) THEN
            RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_UNSIGNED: Statements are published only once every required person signed them.';
        END IF;
        RETURN NEW;
    END IF;
    IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
        RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_FROZEN: What a publication package lists never changes.';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_VERSION: Every change moves the version by one.';
    END IF;
    IF OLD."packageStatus" <> 'PREPARED' OR NEW."packageStatus" NOT IN ('FILED', 'WITHDRAWN') THEN
        RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_STEP: A publication package is filed or withdrawn once.';
    END IF;
    IF (NEW."packageStatus" = 'WITHDRAWN') <> (NEW."closedCode" IS NOT NULL AND NEW."closedAt" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_PUBLICATION_PACKAGE_CLOSED: A withdrawn publication package names why and when.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER erp_publication_package_guard BEFORE INSERT OR UPDATE ON "ErpPublicationPackage"
    FOR EACH ROW EXECUTE FUNCTION erp_publication_package_guard();

CREATE UNIQUE INDEX "ErpReportingProfile_one_approved" ON "ErpReportingProfile"("tenantId", "bookId", "fiscalYear") WHERE "profileStatus" = 'APPROVED';
CREATE UNIQUE INDEX "ErpStatementComparative_one_approved" ON "ErpStatementComparative"("tenantId", "bookId", "fiscalYear") WHERE "comparativeStatus" = 'APPROVED';
CREATE UNIQUE INDEX "ErpStatementSet_one_final_approved" ON "ErpStatementSet"("tenantId", "bookId", "fiscalYear") WHERE "setStatus" = 'APPROVED' AND "statementBasis" = 'FINAL';
CREATE UNIQUE INDEX "ErpPublicationPackage_one_live" ON "ErpPublicationPackage"("setId") WHERE "packageStatus" <> 'WITHDRAWN';

-- ─── Grants: nothing here is ever deleted by the application ───────────────
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpReportingProfile", "ErpStatementMapping", "ErpStatementComparative", "ErpStatementSet", "ErpStatementSignature", "ErpPublicationPackage" TO app_user;
        REVOKE DELETE ON "ErpReportingProfile", "ErpStatementMapping", "ErpStatementComparative", "ErpStatementSet", "ErpStatementSignature", "ErpPublicationPackage" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpReportingProfile', 'ErpStatementMapping', 'ErpStatementComparative', 'ErpStatementSet', 'ErpStatementSignature', 'ErpPublicationPackage']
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
