-- Inflect Business P23: payroll. The reviewed rules, the employer's values,
-- the posting map, what payroll needs about one employment, the pay run with
-- its payslips, and what an approved run owes and would pay.
--
-- Nine new tables, all empty, all retained by the tenant purge (U21), with
-- foreign keys only to Tenant, ErpBook, ErpEmployment, ErpJournal and each
-- other. People and ledger accounts are plain ids. No existing table, type or
-- constraint changes.
--
-- The guards read the evidence themselves: a run needs an approving review of
-- its exact rules, an approved employer profile and the month's approval in
-- force; it is approved by somebody who neither prepared nor submitted it; and
-- it is posted only when the ledger holds its journal.
--
-- FORWARD-ONLY. Rolling the application back leaves the tables unread and the
-- two new permission keys unresolvable (an older build reads a key it does not
-- know as false). Dropping the tables would discard payroll records the law
-- requires.

-- ─── Types, tables, indexes, references ────────────────────────────────────

CREATE TYPE "ErpPayrollVerdict" AS ENUM ('APPROVED', 'REJECTED');
CREATE TYPE "ErpPayrollProfileStatus" AS ENUM ('DRAFT', 'APPROVED', 'REJECTED');
CREATE TYPE "ErpPayrollWorkerKind" AS ENUM ('STANDARD', 'PENSIONER', 'SPECIALIST');
CREATE TYPE "ErpLabourCategory" AS ENUM ('I', 'II', 'III');
CREATE TYPE "ErpPensionCohort" AS ENUM ('BORN_BEFORE_1960', 'BORN_FROM_1960');
CREATE TYPE "ErpPayComponentKind" AS ENUM ('PERMANENT_ALLOWANCE', 'BONUS', 'TAXABLE_BENEFIT', 'TAX_ONLY_BENEFIT', 'EXEMPT_ALLOWANCE', 'NET_DEDUCTION', 'TAX_RELIEF', 'INSURABLE_ELSEWHERE');
CREATE TYPE "ErpPayComponentStatus" AS ENUM ('ACTIVE', 'ENDED');
CREATE TYPE "ErpPayRunKind" AS ENUM ('REGULAR', 'DELTA');
CREATE TYPE "ErpPayRunStatus" AS ENUM ('PREPARED', 'SUBMITTED', 'APPROVED', 'DISCARDED');
CREATE TYPE "ErpPayRunDiscard" AS ENUM ('SOURCE_CHANGED', 'SOURCE_WRONG', 'DATES_WRONG', 'RESULT_REFUSED', 'OTHER');
CREATE TYPE "ErpPayslipStatus" AS ENUM ('CALCULATED', 'ISOLATED');
CREATE TYPE "ErpPayrollLiability" AS ENUM ('NET_PAY', 'INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE', 'NET_DEDUCTIONS');
CREATE TYPE "ErpSalaryInstructionStatus" AS ENUM ('PREPARED', 'WITHDRAWN');
CREATE TYPE "ErpSalaryInstructionWithdrawal" AS ENUM ('WRONG_ACCOUNT', 'WRONG_AMOUNT', 'OTHER_SPECIALIST');

CREATE TABLE "ErpPayrollRuleReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "rulesetCode" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "verdict" "ErpPayrollVerdict" NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "reviewedByUserId" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayrollRuleReview_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayrollEmployerProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "profileNumber" INTEGER NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "activityCode" TEXT NOT NULL,
    "workAccidentBp" INTEGER NOT NULL,
    "floorsJson" JSONB NOT NULL,
    "overtimeBp" INTEGER NOT NULL,
    "holidayBp" INTEGER NOT NULL,
    "nightPerHourMilli" INTEGER NOT NULL,
    "sourceReference" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "profileStatus" "ErpPayrollProfileStatus" NOT NULL DEFAULT 'DRAFT',
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "commandId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpPayrollEmployerProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayrollPostingMap" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "mapNumber" INTEGER NOT NULL,
    "wagesExpenseAccountId" TEXT NOT NULL,
    "contributionsExpenseAccountId" TEXT NOT NULL,
    "netPayAccountId" TEXT NOT NULL,
    "incomeTaxAccountId" TEXT NOT NULL,
    "stateInsuranceAccountId" TEXT NOT NULL,
    "supplementaryPensionAccountId" TEXT NOT NULL,
    "professionalPensionAccountId" TEXT NOT NULL,
    "healthInsuranceAccountId" TEXT NOT NULL,
    "netDeductionsAccountId" TEXT NOT NULL,
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayrollPostingMap_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayTerms" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "termsNumber" INTEGER NOT NULL,
    "workerKind" "ErpPayrollWorkerKind" NOT NULL,
    "labourCategory" "ErpLabourCategory" NOT NULL,
    "pensionCohort" "ErpPensionCohort" NOT NULL,
    "sourceReference" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayTerms_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayComponent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "componentKind" "ErpPayComponentKind" NOT NULL,
    "componentLabel" TEXT NOT NULL,
    "componentAmount" TEXT NOT NULL,
    "fromPeriod" TEXT NOT NULL,
    "toPeriod" TEXT,
    "sourceReference" TEXT NOT NULL,
    "componentStatus" "ErpPayComponentStatus" NOT NULL DEFAULT 'ACTIVE',
    "recordedByUserId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedByUserId" TEXT,
    "endedAt" TIMESTAMP(3),
    "commandId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpPayComponent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "runKind" "ErpPayRunKind" NOT NULL,
    "runNumber" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "originalRunId" TEXT,
    "runStatus" "ErpPayRunStatus" NOT NULL DEFAULT 'PREPARED',
    "accrualOn" DATE NOT NULL,
    "paymentOn" DATE NOT NULL,
    "withholdingOn" DATE NOT NULL,
    "rulesetCode" TEXT NOT NULL,
    "rulesetHash" TEXT NOT NULL,
    "rulesJson" JSONB NOT NULL,
    "ruleReviewId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "postingMapId" TEXT,
    "profileJson" JSONB NOT NULL,
    "timeRevision" INTEGER NOT NULL,
    "timeContentHash" TEXT NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "resultsHash" TEXT NOT NULL,
    "peopleCount" INTEGER NOT NULL,
    "isolatedCount" INTEGER NOT NULL,
    "totalsJson" JSONB NOT NULL,
    "preparedByUserId" TEXT NOT NULL,
    "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "discardCode" "ErpPayRunDiscard",
    "postedJournalId" TEXT,
    "postedAt" TIMESTAMP(3),
    "postedByUserId" TEXT,
    "commandId" TEXT NOT NULL,
    "runNote" TEXT,
    "specialistNote" TEXT,
    "approverEnteredPay" BOOLEAN,
    "isolatedAcknowledged" BOOLEAN,
    "smallGroupAcknowledged" BOOLEAN,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpPayRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayslip" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "slipStatus" "ErpPayslipStatus" NOT NULL,
    "isolationCode" TEXT,
    "frozenInput" TEXT,
    "inputHash" TEXT,
    "payslipFigures" TEXT,
    "payslipDelta" TEXT,
    "figuresHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayslip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpPayrollObligation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "liability" "ErpPayrollLiability" NOT NULL,
    "dueOn" DATE,
    "employerMinor" INTEGER NOT NULL,
    "employeeMinor" INTEGER NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayrollObligation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpSalaryInstruction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "instructionKey" TEXT NOT NULL,
    "instructionStatus" "ErpSalaryInstructionStatus" NOT NULL DEFAULT 'PREPARED',
    "payOn" DATE NOT NULL,
    "instructionAmount" TEXT NOT NULL,
    "instructionIban" TEXT NOT NULL,
    "instructionPayee" TEXT NOT NULL,
    "withdrawalCode" "ErpSalaryInstructionWithdrawal",
    "withdrawnByUserId" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpSalaryInstruction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpPayrollRuleReview_tenantId_bookId_rulesetHash_reviewedAt_idx" ON "ErpPayrollRuleReview"("tenantId", "bookId", "rulesetHash", "reviewedAt");
CREATE INDEX "ErpPayrollRuleReview_bookId_idx" ON "ErpPayrollRuleReview"("bookId");
CREATE INDEX "ErpPayrollEmployerProfile_tenantId_bookId_profileStatus_eff_idx" ON "ErpPayrollEmployerProfile"("tenantId", "bookId", "profileStatus", "effectiveFrom");
CREATE UNIQUE INDEX "ErpPayrollEmployerProfile_bookId_profileNumber_key" ON "ErpPayrollEmployerProfile"("bookId", "profileNumber");
CREATE UNIQUE INDEX "ErpPayrollEmployerProfile_tenantId_commandId_key" ON "ErpPayrollEmployerProfile"("tenantId", "commandId");
CREATE INDEX "ErpPayrollPostingMap_tenantId_bookId_idx" ON "ErpPayrollPostingMap"("tenantId", "bookId");
CREATE UNIQUE INDEX "ErpPayrollPostingMap_bookId_mapNumber_key" ON "ErpPayrollPostingMap"("bookId", "mapNumber");
CREATE INDEX "ErpPayTerms_tenantId_employmentId_idx" ON "ErpPayTerms"("tenantId", "employmentId");
CREATE UNIQUE INDEX "ErpPayTerms_employmentId_termsNumber_key" ON "ErpPayTerms"("employmentId", "termsNumber");
CREATE INDEX "ErpPayComponent_tenantId_employmentId_idx" ON "ErpPayComponent"("tenantId", "employmentId");
CREATE INDEX "ErpPayComponent_employmentId_idx" ON "ErpPayComponent"("employmentId");
CREATE UNIQUE INDEX "ErpPayComponent_tenantId_commandId_key" ON "ErpPayComponent"("tenantId", "commandId");
CREATE INDEX "ErpPayRun_tenantId_bookId_periodCode_runStatus_idx" ON "ErpPayRun"("tenantId", "bookId", "periodCode", "runStatus");
CREATE INDEX "ErpPayRun_ruleReviewId_idx" ON "ErpPayRun"("ruleReviewId");
CREATE INDEX "ErpPayRun_profileId_idx" ON "ErpPayRun"("profileId");
CREATE INDEX "ErpPayRun_originalRunId_idx" ON "ErpPayRun"("originalRunId");
CREATE UNIQUE INDEX "ErpPayRun_tenantId_commandId_key" ON "ErpPayRun"("tenantId", "commandId");
CREATE UNIQUE INDEX "ErpPayRun_bookId_runNumber_key" ON "ErpPayRun"("bookId", "runNumber");
CREATE UNIQUE INDEX "ErpPayRun_postedJournalId_key" ON "ErpPayRun"("postedJournalId");
CREATE INDEX "ErpPayslip_tenantId_employmentId_idx" ON "ErpPayslip"("tenantId", "employmentId");
CREATE UNIQUE INDEX "ErpPayslip_runId_employmentId_key" ON "ErpPayslip"("runId", "employmentId");
CREATE INDEX "ErpPayrollObligation_tenantId_dueOn_idx" ON "ErpPayrollObligation"("tenantId", "dueOn");
CREATE UNIQUE INDEX "ErpPayrollObligation_runId_liability_key" ON "ErpPayrollObligation"("runId", "liability");
CREATE INDEX "ErpSalaryInstruction_tenantId_employmentId_idx" ON "ErpSalaryInstruction"("tenantId", "employmentId");
CREATE INDEX "ErpSalaryInstruction_runId_employmentId_idx" ON "ErpSalaryInstruction"("runId", "employmentId");
CREATE UNIQUE INDEX "ErpSalaryInstruction_tenantId_instructionKey_key" ON "ErpSalaryInstruction"("tenantId", "instructionKey");

ALTER TABLE "ErpPayrollRuleReview" ADD CONSTRAINT "ErpPayrollRuleReview_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollRuleReview" ADD CONSTRAINT "ErpPayrollRuleReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollEmployerProfile" ADD CONSTRAINT "ErpPayrollEmployerProfile_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollEmployerProfile" ADD CONSTRAINT "ErpPayrollEmployerProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollPostingMap" ADD CONSTRAINT "ErpPayrollPostingMap_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollPostingMap" ADD CONSTRAINT "ErpPayrollPostingMap_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayTerms" ADD CONSTRAINT "ErpPayTerms_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayTerms" ADD CONSTRAINT "ErpPayTerms_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayComponent" ADD CONSTRAINT "ErpPayComponent_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayComponent" ADD CONSTRAINT "ErpPayComponent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_ruleReviewId_fkey" FOREIGN KEY ("ruleReviewId") REFERENCES "ErpPayrollRuleReview"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "ErpPayrollEmployerProfile"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_originalRunId_fkey" FOREIGN KEY ("originalRunId") REFERENCES "ErpPayRun"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_postedJournalId_fkey" FOREIGN KEY ("postedJournalId") REFERENCES "ErpJournal"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayslip" ADD CONSTRAINT "ErpPayslip_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ErpPayRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayslip" ADD CONSTRAINT "ErpPayslip_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayslip" ADD CONSTRAINT "ErpPayslip_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollObligation" ADD CONSTRAINT "ErpPayrollObligation_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ErpPayRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpPayrollObligation" ADD CONSTRAINT "ErpPayrollObligation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSalaryInstruction" ADD CONSTRAINT "ErpSalaryInstruction_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ErpPayRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSalaryInstruction" ADD CONSTRAINT "ErpSalaryInstruction_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpSalaryInstruction" ADD CONSTRAINT "ErpSalaryInstruction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── What Prisma cannot say ────────────────────────────────────────────────

-- One regular run of a month at a time, whatever was discarded before it.
CREATE UNIQUE INDEX "ErpPayRun_live_regular_key" ON "ErpPayRun" ("bookId", "periodCode")
    WHERE "runKind" = 'REGULAR' AND "runStatus" <> 'DISCARDED';
-- One correction at a time: a delta is worked out against everything approved.
CREATE UNIQUE INDEX "ErpPayRun_open_delta_key" ON "ErpPayRun" ("bookId", "periodCode")
    WHERE "runKind" = 'DELTA' AND "runStatus" IN ('PREPARED', 'SUBMITTED');
CREATE UNIQUE INDEX "ErpPayRun_live_sequence_key" ON "ErpPayRun" ("bookId", "periodCode", "sequence")
    WHERE "runStatus" <> 'DISCARDED';

-- ─── Shapes ────────────────────────────────────────────────────────────────

ALTER TABLE "ErpPayrollRuleReview" ADD CONSTRAINT "ErpPayrollRuleReview_shape" CHECK (
    "rulesetHash" ~ '^[0-9a-f]{64}$'
    AND length(btrim("rulesetCode")) > 0
    AND length(btrim("evidenceReference")) > 0
);

ALTER TABLE "ErpPayrollEmployerProfile" ADD CONSTRAINT "ErpPayrollEmployerProfile_shape" CHECK (
    "version" >= 1 AND "profileNumber" >= 1
    AND "effectiveFrom" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND "contentHash" ~ '^[0-9a-f]{64}$'
    -- The range the social security budget allows an activity.
    AND "workAccidentBp" BETWEEN 40 AND 110
    -- The Labour Code's floors. The night minimum follows the minimum wage, so
    -- the rule set of the month holds it.
    AND "overtimeBp" BETWEEN 5000 AND 100000
    AND "holidayBp" BETWEEN 10000 AND 100000
    AND "nightPerHourMilli" > 0
    AND jsonb_typeof("floorsJson") = 'object'
    AND (("profileStatus" = 'DRAFT') = ("decidedAt" IS NULL))
    AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
);
-- Nobody decides the values they prepared.
ALTER TABLE "ErpPayrollEmployerProfile" ADD CONSTRAINT "ErpPayrollEmployerProfile_two_people"
    CHECK ("decidedByUserId" IS NULL OR "decidedByUserId" <> "preparedByUserId");

ALTER TABLE "ErpPayrollPostingMap" ADD CONSTRAINT "ErpPayrollPostingMap_shape" CHECK ("mapNumber" >= 1);

ALTER TABLE "ErpPayTerms" ADD CONSTRAINT "ErpPayTerms_shape" CHECK (
    "termsNumber" >= 1 AND "effectiveFrom" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
);

ALTER TABLE "ErpPayComponent" ADD CONSTRAINT "ErpPayComponent_shape" CHECK (
    "version" >= 1
    AND "fromPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND ("toPeriod" IS NULL OR "toPeriod" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
    -- One ended before its first month applies to no month at all.
    AND ("componentStatus" <> 'ACTIVE' OR "toPeriod" IS NULL OR "toPeriod" >= "fromPeriod")
    AND ("componentStatus" <> 'ENDED' OR "toPeriod" IS NOT NULL)
    AND (("componentStatus" = 'ENDED') = ("endedAt" IS NOT NULL))
    AND (("endedAt" IS NULL) = ("endedByUserId" IS NULL))
);

ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_shape" CHECK (
    "version" >= 1 AND "runNumber" >= 1 AND "timeRevision" >= 1
    AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND (("runKind" = 'REGULAR') = ("originalRunId" IS NULL))
    AND CASE "runKind" WHEN 'REGULAR' THEN "sequence" = 0 ELSE "sequence" >= 1 END
    AND "rulesetHash" ~ '^[0-9a-f]{64}$' AND "timeContentHash" ~ '^[0-9a-f]{64}$'
    AND "inputsHash" ~ '^[0-9a-f]{64}$' AND "resultsHash" ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof("rulesJson") = 'object' AND jsonb_typeof("profileJson") = 'object' AND jsonb_typeof("totalsJson") = 'object'
    -- A run over nobody evidences nothing.
    AND "peopleCount" >= 1 AND "isolatedCount" BETWEEN 0 AND "peopleCount"
    AND (("submittedAt" IS NULL) = ("submittedByUserId" IS NULL))
    AND ("runStatus" <> 'PREPARED' OR "submittedAt" IS NULL)
    AND ("runStatus" NOT IN ('SUBMITTED', 'APPROVED') OR "submittedAt" IS NOT NULL)
    AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
    AND (("runStatus" IN ('APPROVED', 'DISCARDED')) = ("decidedAt" IS NOT NULL))
    AND (("runStatus" = 'DISCARDED') = ("discardCode" IS NOT NULL))
    AND (("postedAt" IS NULL) = ("postedByUserId" IS NULL))
    AND ("postedAt" IS NULL OR "runStatus" = 'APPROVED')
    AND ("postedJournalId" IS NULL OR "postedAt" IS NOT NULL)
    -- What an approver confirmed, and whether they entered pay themselves, is kept with the approval and only there.
    AND (("runStatus" = 'APPROVED') = ("approverEnteredPay" IS NOT NULL))
    AND (("runStatus" = 'APPROVED') = ("isolatedAcknowledged" IS NOT NULL))
    AND (("runStatus" = 'APPROVED') = ("smallGroupAcknowledged" IS NOT NULL))
    AND ("runStatus" <> 'APPROVED' OR "isolatedCount" = 0 OR "isolatedAcknowledged")
);
-- Whoever approves a run neither prepared nor submitted it. Anybody who may
-- prepare one may discard it.
ALTER TABLE "ErpPayRun" ADD CONSTRAINT "ErpPayRun_two_people" CHECK (
    "runStatus" <> 'APPROVED'
    OR ("decidedByUserId" <> "preparedByUserId" AND "decidedByUserId" <> "submittedByUserId")
);

ALTER TABLE "ErpPayslip" ADD CONSTRAINT "ErpPayslip_shape" CHECK (
    CASE "slipStatus"
        WHEN 'CALCULATED' THEN "isolationCode" IS NULL AND "frozenInput" IS NOT NULL AND "payslipFigures" IS NOT NULL AND "figuresHash" IS NOT NULL
        ELSE "isolationCode" IS NOT NULL AND "payslipFigures" IS NULL AND "payslipDelta" IS NULL AND "figuresHash" IS NULL
    END
    AND (("frozenInput" IS NULL) = ("inputHash" IS NULL))
    AND ("isolationCode" IS NULL OR "isolationCode" ~ '^[A-Z][A-Z0-9_]{2,59}$')
    AND ("inputHash" IS NULL OR "inputHash" ~ '^[0-9a-f]{64}$')
    AND ("figuresHash" IS NULL OR "figuresHash" ~ '^[0-9a-f]{64}$')
);

ALTER TABLE "ErpPayrollObligation" ADD CONSTRAINT "ErpPayrollObligation_shape" CHECK (
    "amountMinor"::bigint = "employerMinor"::bigint + "employeeMinor"::bigint
);

ALTER TABLE "ErpSalaryInstruction" ADD CONSTRAINT "ErpSalaryInstruction_shape" CHECK (
    starts_with("instructionKey", 'payroll:' || "runId" || ':' || "employmentId" || ':')
    AND substr("instructionKey", length('payroll:' || "runId" || ':' || "employmentId" || ':') + 1) ~ '^[1-9][0-9]{0,5}$'
    AND "version" >= 1
    AND (("instructionStatus" = 'WITHDRAWN') = ("withdrawalCode" IS NOT NULL))
    AND (("withdrawalCode" IS NULL) = ("withdrawnAt" IS NULL))
    AND (("withdrawalCode" IS NULL) = ("withdrawnByUserId" IS NULL))
);
-- One run asks for one person's salary once at a time. A withdrawn instruction
-- makes room for the right one.
CREATE UNIQUE INDEX "ErpSalaryInstruction_standing_key" ON "ErpSalaryInstruction"("runId", "employmentId")
    WHERE "instructionStatus" = 'PREPARED';

-- ─── Written once ──────────────────────────────────────────────────────────

-- No update but a key-rotation re-wrap of the encrypted columns the trigger
-- names, under a new master key or to the workspace's own.
CREATE OR REPLACE FUNCTION erp_payroll_written_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), COALESCE(TG_ARGV, ARRAY[]::text[])) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP_PAYROLL_WRITTEN_ONCE: a payroll record is never rewritten (%)', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpPayrollRuleReview"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once();
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpPayrollPostingMap"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once();
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpPayTerms"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once();
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpPayslip"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once('frozenInput', 'payslipFigures', 'payslipDelta');
CREATE TRIGGER erp_payroll_written_once BEFORE UPDATE ON "ErpPayrollObligation"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_written_once();

-- ─── Setup: reviews, profiles, the posting map ─────────────────────────────

-- The book is this workspace's, and the caller holds its payroll lock until
-- the transaction ends. Every numbered payroll record takes it, and the
-- product takes the same key (lockPayrollInTx in payroll/gate.ts).
CREATE OR REPLACE FUNCTION erp_payroll_lock_book(tenant text, book text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('erp-payroll:' || tenant || ':' || book));
    PERFORM 1 FROM "ErpBook" WHERE "id" = book AND "tenantId" = tenant;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the book is not in this workspace';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION erp_payroll_rule_review_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payroll_rule_review_guard BEFORE INSERT ON "ErpPayrollRuleReview"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_rule_review_guard();

CREATE OR REPLACE FUNCTION erp_payroll_profile_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['profileStatus', 'decidedByUserId', 'decidedAt', 'version'];
    last_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
        SELECT COALESCE(max("profileNumber"), 0) INTO last_number
          FROM "ErpPayrollEmployerProfile" WHERE "bookId" = NEW."bookId";
        IF NEW."profileNumber" <> last_number + 1 OR NEW."profileStatus" <> 'DRAFT' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYROLL_PROFILE_STEP: profiles are drafted, and numbered in order';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."profileStatus" <> 'DRAFT' OR NEW."profileStatus" = 'DRAFT' OR NEW."version" <> OLD."version" + 1
       OR (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_PROFILE_FIXED: a profile is only decided, once';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payroll_profile_guard BEFORE INSERT OR UPDATE ON "ErpPayrollEmployerProfile"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_profile_guard();

-- Every account is a posting account of the same book, which payroll may post.
CREATE OR REPLACE FUNCTION erp_payroll_posting_map_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_number integer;
    account text;
BEGIN
    PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
    SELECT COALESCE(max("mapNumber"), 0) INTO last_number FROM "ErpPayrollPostingMap" WHERE "bookId" = NEW."bookId";
    IF NEW."mapNumber" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_MAP_STEP: posting maps are numbered in order';
    END IF;
    FOREACH account IN ARRAY ARRAY[
        NEW."wagesExpenseAccountId", NEW."contributionsExpenseAccountId", NEW."netPayAccountId", NEW."incomeTaxAccountId",
        NEW."stateInsuranceAccountId", NEW."supplementaryPensionAccountId", NEW."professionalPensionAccountId",
        NEW."healthInsuranceAccountId", NEW."netDeductionsAccountId"
    ] LOOP
        PERFORM 1 FROM "ErpAccount"
          WHERE "id" = account AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId"
            AND "kind" = 'POSTING' AND "controlKind" IN ('NONE', 'PAYROLL');
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_MAP_ACCOUNT: payroll posts only to posting accounts of its own book';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payroll_posting_map_guard BEFORE INSERT ON "ErpPayrollPostingMap"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_posting_map_guard();

-- ─── What payroll needs about one employment ───────────────────────────────

CREATE OR REPLACE FUNCTION erp_pay_terms_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_number integer;
BEGIN
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the employment is not in this workspace';
    END IF;
    SELECT COALESCE(max("termsNumber"), 0) INTO last_number FROM "ErpPayTerms" WHERE "employmentId" = NEW."employmentId";
    IF NEW."termsNumber" <> last_number + 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_TERMS_STEP: pay terms are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_pay_terms_guard BEFORE INSERT ON "ErpPayTerms"
    FOR EACH ROW EXECUTE FUNCTION erp_pay_terms_guard();

CREATE OR REPLACE FUNCTION erp_pay_component_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['toPeriod', 'componentStatus', 'endedByUserId', 'endedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the employment is not in this workspace';
        END IF;
        IF NEW."componentStatus" <> 'ACTIVE' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYROLL_COMPONENT_STEP: a pay component starts active';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['componentLabel', 'componentAmount']) THEN
        RETURN NEW;
    END IF;
    IF OLD."componentStatus" <> 'ACTIVE' OR NEW."componentStatus" <> 'ENDED' OR NEW."version" <> OLD."version" + 1
       OR (OLD."toPeriod" IS NOT NULL AND NEW."toPeriod" > OLD."toPeriod")
       OR (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_COMPONENT_FIXED: a pay component is only ended, once, and never later than it said';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_pay_component_guard BEFORE INSERT OR UPDATE ON "ErpPayComponent"
    FOR EACH ROW EXECUTE FUNCTION erp_pay_component_guard();

-- ─── The run ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_pay_run_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    step_columns text[] := ARRAY['runStatus', 'submittedByUserId', 'submittedAt', 'decidedByUserId', 'decidedAt', 'discardCode', 'specialistNote',
        'approverEnteredPay', 'isolatedAcknowledged', 'smallGroupAcknowledged', 'version'];
    stamp_columns text[] := ARRAY['postedJournalId', 'postedAt', 'postedByUserId', 'version'];
    last_number integer;
    review record;
    slips integer;
    left_out integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
        SELECT COALESCE(max("runNumber"), 0) INTO last_number FROM "ErpPayRun" WHERE "bookId" = NEW."bookId";
        IF NEW."runNumber" <> last_number + 1 OR NEW."runStatus" <> 'PREPARED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYROLL_RUN_STEP: runs are prepared, and numbered in order';
        END IF;
        IF to_char(NEW."accrualOn", 'YYYY-MM') < NEW."periodCode" OR to_char(NEW."paymentOn", 'YYYY-MM') < NEW."periodCode"
           OR to_char(NEW."withholdingOn", 'YYYY-MM') < NEW."periodCode" THEN
            RAISE EXCEPTION 'ERP_PAYROLL_DATES: a month is not booked, paid or taxed before it begins';
        END IF;
        -- The latest verdict on exactly these rules approves them.
        SELECT "id", "verdict", "rulesetCode" INTO review FROM "ErpPayrollRuleReview"
          WHERE "bookId" = NEW."bookId" AND "tenantId" = NEW."tenantId" AND "rulesetHash" = NEW."rulesetHash"
          ORDER BY "reviewedAt" DESC, "id" DESC LIMIT 1;
        IF NOT FOUND OR review."id" <> NEW."ruleReviewId" OR review."verdict" <> 'APPROVED' OR review."rulesetCode" <> NEW."rulesetCode" THEN
            RAISE EXCEPTION 'ERP_PAYROLL_RULES_NOT_REVIEWED: the rules have no approving review';
        END IF;
        PERFORM 1 FROM "ErpPayrollEmployerProfile"
          WHERE "id" = NEW."profileId" AND "bookId" = NEW."bookId" AND "tenantId" = NEW."tenantId"
            AND "profileStatus" = 'APPROVED' AND "effectiveFrom" <= NEW."periodCode";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_PROFILE_NOT_APPROVED: the employer''s values are not approved for the month';
        END IF;
        -- The accounts in use now. An approval is refused once they are not the ones in
        -- use, so these are the accounts it approves, and the run is posted to them.
        SELECT "id" INTO NEW."postingMapId" FROM "ErpPayrollPostingMap"
          WHERE "bookId" = NEW."bookId" AND "tenantId" = NEW."tenantId" ORDER BY "mapNumber" DESC LIMIT 1;
        PERFORM 1 FROM "ErpTimeMonthApproval"
          WHERE "bookId" = NEW."bookId" AND "tenantId" = NEW."tenantId" AND "periodCode" = NEW."periodCode"
            AND "revision" = NEW."timeRevision" AND "contentHash" = NEW."timeContentHash" AND "approvalStatus" = 'APPROVED';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_TIME_NOT_APPROVED: the month''s hours are not approved, or changed since';
        END IF;
        IF NEW."runKind" = 'DELTA' THEN
            PERFORM 1 FROM "ErpPayRun"
              WHERE "id" = NEW."originalRunId" AND "tenantId" = NEW."tenantId" AND "bookId" = NEW."bookId"
                AND "periodCode" = NEW."periodCode" AND "runKind" = 'REGULAR' AND "runStatus" = 'APPROVED' AND "postedAt" IS NOT NULL;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_PAYROLL_NOTHING_POSTED: a correction follows the month''s posted run';
            END IF;
            SELECT COALESCE(max("sequence"), 0) INTO last_number FROM "ErpPayRun"
              WHERE "bookId" = NEW."bookId" AND "periodCode" = NEW."periodCode" AND "runStatus" <> 'DISCARDED';
            IF NEW."sequence" <> last_number + 1 THEN
                RAISE EXCEPTION 'ERP_PAYROLL_RUN_STEP: corrections of a month are numbered in order';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['runNote', 'specialistNote']) THEN
        RETURN NEW;
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_RUN_VERSION: a run moves one version at a time';
    END IF;

    IF NEW."runStatus" <> OLD."runStatus" THEN
        IF (to_jsonb(NEW) - step_columns) IS DISTINCT FROM (to_jsonb(OLD) - step_columns)
           OR (OLD."specialistNote" IS NOT NULL AND NEW."specialistNote" IS DISTINCT FROM OLD."specialistNote") THEN
            RAISE EXCEPTION 'ERP_PAYROLL_RUN_FIXED: what a run read and worked out is never changed';
        END IF;
        IF NOT ((OLD."runStatus" = 'PREPARED' AND NEW."runStatus" IN ('SUBMITTED', 'DISCARDED'))
             OR (OLD."runStatus" = 'SUBMITTED' AND NEW."runStatus" IN ('APPROVED', 'DISCARDED'))) THEN
            RAISE EXCEPTION 'ERP_PAYROLL_RUN_STEP: a run does not move from % to %', OLD."runStatus", NEW."runStatus";
        END IF;
        IF NEW."runStatus" <> 'SUBMITTED'
           AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId") THEN
            RAISE EXCEPTION 'ERP_PAYROLL_RUN_FIXED: who submitted a run is never changed';
        END IF;
        IF NEW."runStatus" = 'SUBMITTED' THEN
            SELECT count(*), count(*) FILTER (WHERE "slipStatus" = 'ISOLATED') INTO slips, left_out FROM "ErpPayslip" WHERE "runId" = NEW."id";
            IF slips <> NEW."peopleCount" OR left_out <> NEW."isolatedCount" THEN
                RAISE EXCEPTION 'ERP_PAYROLL_RUN_INCOMPLETE: the run does not hold the payslips it counts';
            END IF;
        END IF;
        IF NEW."runStatus" = 'APPROVED' AND NEW."isolatedCount" = NEW."peopleCount" THEN
            RAISE EXCEPTION 'ERP_PAYROLL_NOBODY_CALCULATED: a run that calculated nobody is not approved';
        END IF;
        RETURN NEW;
    END IF;

    -- The only other move: the ledger holds the run's journal. Once.
    IF OLD."runStatus" <> 'APPROVED' OR OLD."postedAt" IS NOT NULL OR NEW."postedAt" IS NULL
       OR (to_jsonb(NEW) - stamp_columns) IS DISTINCT FROM (to_jsonb(OLD) - stamp_columns) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_RUN_FIXED: an approved run is only posted, once';
    END IF;
    IF NEW."postedJournalId" IS NOT NULL THEN
        PERFORM 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
          WHERE j."id" = NEW."postedJournalId" AND j."tenantId" = NEW."tenantId" AND j."bookId" = NEW."bookId"
            AND j."status" = 'POSTED' AND s."documentType" = 'PAY_RUN' AND s."sourceId" = NEW."id";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_JOURNAL: the ledger holds no posted journal of this run';
        END IF;
    ELSE
        -- A correction that moves nothing owed has no journal to name.
        PERFORM 1 FROM "ErpPayrollObligation" WHERE "runId" = NEW."id" AND ("employerMinor" <> 0 OR "employeeMinor" <> 0);
        IF FOUND OR NEW."runKind" <> 'DELTA' THEN
            RAISE EXCEPTION 'ERP_PAYROLL_JOURNAL: a run with amounts is posted with its journal';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_pay_run_guard BEFORE INSERT OR UPDATE ON "ErpPayRun"
    FOR EACH ROW EXECUTE FUNCTION erp_pay_run_guard();

-- A payslip joins a run being prepared, for somebody of the same employer. The
-- share lock makes a submit wait for it, or it for the submit.
CREATE OR REPLACE FUNCTION erp_payslip_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run record;
BEGIN
    SELECT "bookId", "runKind", "runStatus" INTO run FROM "ErpPayRun"
      WHERE "id" = NEW."runId" AND "tenantId" = NEW."tenantId" FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the run is not in this workspace';
    END IF;
    IF run."runStatus" <> 'PREPARED' THEN
        RAISE EXCEPTION 'ERP_PAYROLL_RUN_FIXED: a payslip joins only a run being prepared';
    END IF;
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId" AND "bookId" = run."bookId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_CROSS_TENANT: the employment is not with this employer';
    END IF;
    IF NEW."slipStatus" = 'CALCULATED' AND (run."runKind" = 'DELTA') <> (NEW."payslipDelta" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_PAYSLIP_DELTA: a correction''s payslips say what they change, and no others do';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payslip_guard BEFORE INSERT ON "ErpPayslip"
    FOR EACH ROW EXECUTE FUNCTION erp_payslip_guard();

CREATE OR REPLACE FUNCTION erp_payroll_obligation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "ErpPayRun"
      WHERE "id" = NEW."runId" AND "tenantId" = NEW."tenantId" AND "runStatus" = 'APPROVED' AND "postedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_NOT_APPROVED: only an approved run not yet posted gains an obligation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payroll_obligation_guard BEFORE INSERT ON "ErpPayrollObligation"
    FOR EACH ROW EXECUTE FUNCTION erp_payroll_obligation_guard();

-- An instruction pays what a month still owes a person. The amounts are
-- encrypted, so the product holds their sum under the payroll lock taken here;
-- this holds what the database can see: the newest approved run of the person's
-- month, and one number after another. Afterwards it is only withdrawn, once.
CREATE OR REPLACE FUNCTION erp_salary_instruction_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run record;
    written integer;
    moving text[] := ARRAY['instructionStatus', 'withdrawalCode', 'withdrawnByUserId', 'withdrawnAt', 'version'];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['instructionAmount', 'instructionIban', 'instructionPayee']) THEN
            RETURN NEW;
        END IF;
        IF to_jsonb(OLD) - moving <> to_jsonb(NEW) - moving THEN
            RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_FIXED: an instruction is withdrawn, never rewritten';
        END IF;
        IF OLD."instructionStatus" <> 'PREPARED' OR NEW."instructionStatus" <> 'WITHDRAWN' OR NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_STEP: a prepared instruction is withdrawn once';
        END IF;
        -- Changing where somebody is paid takes a person who had no hand in the run's figures.
        PERFORM 1 FROM "ErpPayRun"
          WHERE "id" = NEW."runId" AND NEW."withdrawnByUserId" IN ("preparedByUserId", "submittedByUserId");
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_SECOND_PERSON: whoever prepared or submitted a run withdraws none of its instructions';
        END IF;
        RETURN NEW;
    END IF;

    SELECT r."bookId", r."periodCode", r."sequence" INTO run
      FROM "ErpPayRun" r JOIN "ErpPayslip" p ON p."runId" = r."id"
      WHERE r."id" = NEW."runId" AND r."tenantId" = NEW."tenantId" AND r."runStatus" = 'APPROVED'
        AND p."employmentId" = NEW."employmentId" AND p."slipStatus" = 'CALCULATED';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_NOT_APPROVED: an instruction pays a calculated payslip of an approved run';
    END IF;
    PERFORM erp_payroll_lock_book(NEW."tenantId", run."bookId");
    IF NEW."instructionStatus" <> 'PREPARED' OR NEW."version" <> 1 THEN
        RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_STEP: an instruction starts prepared';
    END IF;
    PERFORM 1 FROM "ErpPayRun" r JOIN "ErpPayslip" p ON p."runId" = r."id"
      WHERE r."bookId" = run."bookId" AND r."periodCode" = run."periodCode" AND r."sequence" > run."sequence"
        AND r."runStatus" = 'APPROVED' AND p."employmentId" = NEW."employmentId" AND p."slipStatus" = 'CALCULATED';
    IF FOUND THEN
        RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_LATER_RUN: a later approved run of the month holds this person';
    END IF;
    SELECT count(*) INTO written FROM "ErpSalaryInstruction"
      WHERE "runId" = NEW."runId" AND "employmentId" = NEW."employmentId";
    IF NEW."instructionKey" <> 'payroll:' || NEW."runId" || ':' || NEW."employmentId" || ':' || (written + 1) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_KEY: a run''s instructions to one person are numbered in order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_salary_instruction_guard BEFORE INSERT OR UPDATE ON "ErpSalaryInstruction"
    FOR EACH ROW EXECUTE FUNCTION erp_salary_instruction_guard();

-- ─── Grants ────────────────────────────────────────────────────────────────

-- The rotation sweeps re-wrap as the owning role. So a written-once table needs
-- no UPDATE here, and the others only on the columns a decision moves: never on
-- an amount, an account or a figure, whose ciphertext no trigger can read.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpPayrollRuleReview", "ErpPayrollEmployerProfile", "ErpPayrollPostingMap", "ErpPayTerms",
            "ErpPayComponent", "ErpPayRun", "ErpPayslip", "ErpPayrollObligation", "ErpSalaryInstruction" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpPayrollRuleReview", "ErpPayrollEmployerProfile", "ErpPayrollPostingMap", "ErpPayTerms",
            "ErpPayComponent", "ErpPayRun", "ErpPayslip", "ErpPayrollObligation", "ErpSalaryInstruction" FROM app_user;
        GRANT UPDATE ("profileStatus", "decidedByUserId", "decidedAt", "version") ON "ErpPayrollEmployerProfile" TO app_user;
        GRANT UPDATE ("toPeriod", "componentStatus", "endedByUserId", "endedAt", "version") ON "ErpPayComponent" TO app_user;
        -- The note is written by the decision that sets it, once.
        GRANT UPDATE ("runStatus", "submittedByUserId", "submittedAt", "decidedByUserId", "decidedAt", "discardCode", "specialistNote",
            "approverEnteredPay", "isolatedAcknowledged", "smallGroupAcknowledged", "postedJournalId", "postedAt", "postedByUserId",
            "version") ON "ErpPayRun" TO app_user;
        GRANT UPDATE ("instructionStatus", "withdrawalCode", "withdrawnByUserId", "withdrawnAt", "version")
            ON "ErpSalaryInstruction" TO app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpPayrollRuleReview', 'ErpPayrollEmployerProfile', 'ErpPayrollPostingMap', 'ErpPayTerms',
                             'ErpPayComponent', 'ErpPayRun', 'ErpPayslip', 'ErpPayrollObligation', 'ErpSalaryInstruction']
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
