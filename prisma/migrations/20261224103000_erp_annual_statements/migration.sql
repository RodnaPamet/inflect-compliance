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
ALTER TABLE "ErpReportingProfile" ADD CONSTRAINT "ErpReportingProfile_two_people" CHECK ("profileStatus" NOT IN ('APPROVED','SUPERSEDED') OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId"));
ALTER TABLE "ErpStatementMapping" ADD CONSTRAINT "ErpStatementMapping_shape" CHECK ("revision" >= 1);
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_shape" CHECK ("sourceCurrency" IN ('BGN','EUR') AND "comparativeStatus" IN ('PROPOSED','APPROVED','REJECTED','SUPERSEDED') AND "fiscalYear" BETWEEN 2000 AND 2100 AND "revision" >= 1);
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_decided" CHECK (("comparativeStatus" = 'PROPOSED') = ("decidedByUserId" IS NULL AND "decidedAt" IS NULL));
ALTER TABLE "ErpStatementComparative" ADD CONSTRAINT "ErpStatementComparative_two_people" CHECK ("comparativeStatus" NOT IN ('APPROVED','SUPERSEDED') OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId"));
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_shape" CHECK ("statementBasis" IN ('PROVISIONAL','FINAL') AND "framework" IN ('NAS','IFRS') AND "setStatus" IN ('DRAFT','PENDING_APPROVAL','APPROVED','INVALIDATED','RETURNED','WITHDRAWN','SUPERSEDED') AND "blockerCount" >= 0 AND "revision" >= 1);
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_approved" CHECK (("setStatus" IN ('APPROVED','SUPERSEDED')) = ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_clean" CHECK ("setStatus" NOT IN ('PENDING_APPROVAL','APPROVED','SUPERSEDED') OR "blockerCount" = 0);
ALTER TABLE "ErpStatementSet" ADD CONSTRAINT "ErpStatementSet_two_people" CHECK ("approvedByUserId" IS NULL OR ("approvedByUserId" <> "preparedByUserId" AND "approvedByUserId" IS DISTINCT FROM "submittedByUserId"));
ALTER TABLE "ErpStatementSignature" ADD CONSTRAINT "ErpStatementSignature_shape" CHECK ("signerRole" IN ('PREPARER','MANAGER','AUDITOR'));
ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_shape" CHECK ("packageStatus" IN ('PREPARED','FILED','WITHDRAWN') AND "packageNo" >= 1);
ALTER TABLE "ErpPublicationPackage" ADD CONSTRAINT "ErpPublicationPackage_filed" CHECK (("packageStatus" = 'FILED') = ("externalReference" IS NOT NULL AND "filedOn" IS NOT NULL AND "filedByUserId" IS NOT NULL));

-- ─── Guards ────────────────────────────────────────────────────────────────
-- @@GUARDS@@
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
