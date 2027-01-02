-- The yearly settlement of income tax from employment and the yearly statement
-- made from it (Inflect Business P32.3). Nothing already stored is changed.

CREATE TABLE "ErpYearSettlement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "settlementStatus" TEXT NOT NULL,
    "mainEmployer" BOOLEAN NOT NULL,
    "yearFacts" TEXT NOT NULL,
    "yearFigures" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "rulesCode" TEXT NOT NULL,
    "warningCodes" TEXT[],
    "acceptedWarnings" TEXT[],
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "discardCode" TEXT,
    "differenceDone" BOOLEAN,
    "differenceOn" DATE,
    "differenceEvidence" TEXT,
    "differenceByUserId" TEXT,
    "differenceRecordedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpYearSettlement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpYearSettlement_tenantId_commandId_key" ON "ErpYearSettlement"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpYearSettlement_tenantId_bookId_taxYear_employeeId_revisi_key" ON "ErpYearSettlement"("tenantId", "bookId", "taxYear", "employeeId", "revision");
CREATE UNIQUE INDEX "ErpYearSettlement_one_undecided" ON "ErpYearSettlement"("tenantId", "bookId", "taxYear", "employeeId") WHERE "settlementStatus" = 'PREPARED';
CREATE INDEX "ErpYearSettlement_tenantId_employeeId_idx" ON "ErpYearSettlement"("tenantId", "employeeId");

CREATE TABLE "ErpYearStatement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "taxYear" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "statementStatus" TEXT NOT NULL,
    "statementRows" TEXT NOT NULL,
    "peopleCount" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "warningCodes" TEXT[],
    "acceptedWarnings" TEXT[],
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "discardCode" TEXT,
    "statementResult" TEXT,
    "resultReference" TEXT,
    "resultOn" DATE,
    "resultByUserId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpYearStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErpYearStatement_tenantId_commandId_key" ON "ErpYearStatement"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpYearStatement_tenantId_bookId_taxYear_sequence_key" ON "ErpYearStatement"("tenantId", "bookId", "taxYear", "sequence");
CREATE UNIQUE INDEX "ErpYearStatement_one_unsettled" ON "ErpYearStatement"("tenantId", "bookId", "taxYear")
    WHERE "statementStatus" = 'PREPARED' OR ("statementStatus" = 'APPROVED' AND "statementResult" IS NULL);

ALTER TABLE "ErpYearSettlement" ADD CONSTRAINT "ErpYearSettlement_tenantId_bookId_fkey"
    FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpYearSettlement" ADD CONSTRAINT "ErpYearSettlement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpYearStatement" ADD CONSTRAINT "ErpYearStatement_tenantId_bookId_fkey"
    FOREIGN KEY ("tenantId", "bookId") REFERENCES "ErpBook"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpYearStatement" ADD CONSTRAINT "ErpYearStatement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ErpYearSettlement" ADD CONSTRAINT "ErpYearSettlement_shape" CHECK (
    "settlementStatus" IN ('PREPARED', 'APPROVED', 'DISCARDED') AND "taxYear" BETWEEN 2026 AND 2100 AND "revision" >= 1
    AND ("settlementStatus" = 'PREPARED') = ("decidedByUserId" IS NULL) AND ("decidedByUserId" IS NULL) = ("decidedAt" IS NULL)
    AND ("settlementStatus" = 'DISCARDED') = ("discardCode" IS NOT NULL)
    AND ("settlementStatus" <> 'APPROVED' OR "decidedByUserId" <> "preparedByUserId")
    AND ("differenceDone" IS NULL OR ("settlementStatus" = 'APPROVED' AND "mainEmployer"))
    AND ("differenceDone" IS NULL) = ("differenceByUserId" IS NULL) AND ("differenceDone" IS NULL) = ("differenceRecordedAt" IS NULL)
    AND (COALESCE("differenceDone", false)) = ("differenceOn" IS NOT NULL) AND ("differenceEvidence" IS NULL OR "differenceDone" IS NOT NULL)
);
ALTER TABLE "ErpYearStatement" ADD CONSTRAINT "ErpYearStatement_shape" CHECK (
    "statementStatus" IN ('PREPARED', 'APPROVED', 'DISCARDED') AND "taxYear" BETWEEN 2026 AND 2100 AND "sequence" >= 1 AND "peopleCount" >= 1
    AND ("statementStatus" = 'PREPARED') = ("decidedByUserId" IS NULL) AND ("decidedByUserId" IS NULL) = ("decidedAt" IS NULL)
    AND ("statementStatus" = 'DISCARDED') = ("discardCode" IS NOT NULL)
    AND ("statementStatus" <> 'APPROVED' OR "decidedByUserId" <> "preparedByUserId")
    AND ("statementResult" IS NULL OR ("statementResult" IN ('ACCEPTED', 'REFUSED') AND "statementStatus" = 'APPROVED'))
    AND ("statementResult" IS NULL) = ("resultReference" IS NULL) AND ("statementResult" IS NULL) = ("resultOn" IS NULL) AND ("statementResult" IS NULL) = ("resultByUserId" IS NULL)
);

-- A settlement and a statement are decided once, by somebody else, and what
-- came of an approved one is recorded once. Nothing they say ever changes.
CREATE OR REPLACE FUNCTION erp_year_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    status_column text := TG_ARGV[0];
    decision text[] := ARRAY[TG_ARGV[0], 'decidedByUserId', 'decidedAt', 'discardCode', 'acceptedWarnings', 'version'];
    sealed text[] := string_to_array(TG_ARGV[1], ',');
    outcome_mark text := TG_ARGV[2];
    outcome text[] := string_to_array(TG_ARGV[3], ',') || ARRAY['version'];
    o jsonb;
    n jsonb := to_jsonb(NEW);
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_YEAR_CROSS_TENANT: the book is not in this workspace';
        END IF;
        IF n ->> status_column <> 'PREPARED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_YEAR_STEP: a year''s record starts as prepared';
        END IF;
        RETURN NEW;
    END IF;
    o := to_jsonb(OLD);
    IF erp_hr_only_rewraps(o, n, sealed) THEN
        RETURN NEW;
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_YEAR_STEP: a change names the version it read';
    END IF;
    IF o ->> status_column = 'PREPARED' AND n ->> status_column IN ('APPROVED', 'DISCARDED') AND (o - decision) = (n - decision) THEN
        RETURN NEW;
    END IF;
    IF o ->> status_column = 'APPROVED' AND n ->> status_column = 'APPROVED' AND o ->> outcome_mark IS NULL AND n ->> outcome_mark IS NOT NULL
       AND (o - outcome) = (n - outcome) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_YEAR_FIXED: a year''s record is decided once and never changed';
END;
$$;
CREATE TRIGGER erp_year_settlement_guard BEFORE INSERT OR UPDATE ON "ErpYearSettlement" FOR EACH ROW EXECUTE FUNCTION erp_year_record_guard(
    'settlementStatus', 'yearFacts,yearFigures,differenceEvidence', 'differenceDone', 'differenceDone,differenceOn,differenceEvidence,differenceByUserId,differenceRecordedAt');
CREATE TRIGGER erp_year_statement_guard BEFORE INSERT OR UPDATE ON "ErpYearStatement" FOR EACH ROW EXECUTE FUNCTION erp_year_record_guard(
    'statementStatus', 'statementRows', 'statementResult', 'statementResult,resultReference,resultOn,resultByUserId');

-- ─── Grants and row-level security ─────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpYearSettlement", "ErpYearStatement" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpYearSettlement", "ErpYearStatement" FROM app_user;
        GRANT UPDATE ("settlementStatus", "decidedByUserId", "decidedAt", "discardCode", "acceptedWarnings", "differenceDone", "differenceOn", "differenceEvidence",
            "differenceByUserId", "differenceRecordedAt", "version") ON "ErpYearSettlement" TO app_user;
        GRANT UPDATE ("statementStatus", "decidedByUserId", "decidedAt", "discardCode", "acceptedWarnings", "statementResult", "resultReference", "resultOn",
            "resultByUserId", "version") ON "ErpYearStatement" TO app_user;
    END IF;
END
$$;

ALTER TABLE "ErpYearSettlement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpYearSettlement" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpYearSettlement" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpYearSettlement" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpYearSettlement" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpYearSettlement" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
ALTER TABLE "ErpYearStatement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ErpYearStatement" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ErpYearStatement" USING ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY tenant_isolation_insert ON "ErpYearStatement" FOR INSERT WITH CHECK ("tenantId" = current_setting('app.tenant_id', true)::text);
CREATE POLICY superuser_bypass ON "ErpYearStatement" USING (current_setting('role') != 'app_user');
CREATE POLICY module_visibility ON "ErpYearStatement" AS RESTRICTIVE FOR ALL
    USING (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')))
    WITH CHECK (current_setting('role') != 'app_user' OR 'ERP' = ANY (string_to_array(current_setting('app.held_modules', true), ',')));
