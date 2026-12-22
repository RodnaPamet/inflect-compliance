-- Inflect Business P22: employment records, the records prepared for the
-- Employment Register, attendance, leave and the approved month.
--
-- Ten new tables, all empty, all retained by the tenant purge (U21), with
-- foreign keys only to Tenant, ErpBook, ErpNapAuthority and each other.
-- GRC's Employee is named by id and never written (U22). One CHECK on
-- TenantMembership is widened by one restricted key, `erp.medical_view`.
--
-- FORWARD-ONLY. Rolling the application back leaves the tables unread and the
-- key unresolvable (an older build reads every key it does not know as
-- false). Dropping the tables would discard payroll records the law requires.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ─── Types, tables, indexes, references ────────────────────────────────────

CREATE TYPE "ErpEmploymentStatus" AS ENUM ('PREPARING', 'READY_TO_START', 'ACTIVE', 'ENDED', 'CANCELLED');
CREATE TYPE "ErpEmploymentRestriction" AS ENUM ('DSAR_ERASURE', 'HR_REQUEST');
CREATE TYPE "ErpPersonalIdentifierKind" AS ENUM ('EGN', 'LNCH', 'NAP_SERVICE_NUMBER');
CREATE TYPE "ErpContractChange" AS ENUM ('INITIAL', 'AMENDMENT', 'CORRECTION');
CREATE TYPE "ErpContractBasis" AS ENUM ('INDEFINITE', 'FIXED_TERM', 'PROBATION');
CREATE TYPE "ErpEmploymentEventKind" AS ENUM ('HIRE', 'AMENDMENT', 'TERMINATION');
CREATE TYPE "ErpEmploymentEventStatus" AS ENUM ('OPEN', 'REGISTERED', 'CANCELLED');
CREATE TYPE "ErpTerminationGround" AS ENUM ('MUTUAL_AGREEMENT', 'EMPLOYEE_NOTICE', 'EMPLOYER_NOTICE', 'TERM_EXPIRED', 'PROBATION_ENDED', 'DISCIPLINARY', 'OTHER_STATUTORY');
CREATE TYPE "ErpSubmissionKind" AS ENUM ('INITIAL', 'REMEDIATION', 'CORRECTION');
CREATE TYPE "ErpSubmissionStatus" AS ENUM ('DRAFT', 'VALIDATED', 'APPROVED', 'READY', 'DISPATCHING', 'RECEIVED', 'AWAITING_EVIDENCE', 'UNKNOWN', 'ACCEPTED', 'REJECTED', 'CANCELLED');
CREATE TYPE "ErpShiftKind" AS ENUM ('PLANNED', 'WORKED');
CREATE TYPE "ErpShiftStatus" AS ENUM ('RECORDED', 'APPROVED', 'VOIDED');
CREATE TYPE "ErpAbsenceKind" AS ENUM ('PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS');
CREATE TYPE "ErpAbsenceStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "ErpLeaveEntryKind" AS ENUM ('OPENING', 'TAKEN', 'RETURNED');
CREATE TYPE "ErpTimeMonthStatus" AS ENUM ('APPROVED', 'REOPENED');
CREATE TYPE "ErpTimeReopenCause" AS ENUM ('LATE_TIME_ENTRY', 'LATE_ABSENCE', 'WRONG_SCHEDULE', 'PAYROLL_QUERY');
CREATE TYPE "ErpPayCode" AS ENUM ('REGULAR', 'OVERTIME', 'NIGHT', 'HOLIDAY', 'PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS');

CREATE TABLE "ErpEmployment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "employmentNumber" TEXT NOT NULL,
    "status" "ErpEmploymentStatus" NOT NULL DEFAULT 'PREPARING',
    "scheduledStartOn" DATE NOT NULL,
    "registeredStartOn" DATE,
    "actualStartOn" DATE,
    "endedOn" DATE,
    "timeZone" TEXT NOT NULL,
    "accountUserId" TEXT,
    "restrictedAt" TIMESTAMP(3),
    "restrictionBasis" "ErpEmploymentRestriction",
    "restrictedByUserId" TEXT,
    "createKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpEmployment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpEmployeeStatutoryRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "statutoryName" TEXT NOT NULL,
    "identifierKind" "ErpPersonalIdentifierKind" NOT NULL,
    "personalIdentifier" TEXT NOT NULL,
    "personalIdentifierHash" TEXT NOT NULL,
    "bankIban" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpEmployeeStatutoryRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpEmploymentContractVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "changeKind" "ErpContractChange" NOT NULL,
    "correctsVersionId" TEXT,
    "signedOn" DATE NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "positionTitle" TEXT NOT NULL,
    "occupationCode" TEXT NOT NULL,
    "contractBasis" "ErpContractBasis" NOT NULL,
    "termEndsOn" DATE,
    "workDays" INTEGER[],
    "dailyMinutes" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "breakMinutes" INTEGER NOT NULL,
    "annualLeaveDays" INTEGER NOT NULL,
    "baseSalary" TEXT NOT NULL,
    "salaryCurrency" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "commandId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpEmploymentContractVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpEmploymentEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "eventKind" "ErpEmploymentEventKind" NOT NULL,
    "contractVersionId" TEXT,
    "occurredOn" DATE NOT NULL,
    "effectiveOn" DATE NOT NULL,
    "submitBy" DATE NOT NULL,
    "correctBy" DATE,
    "terminationGround" "ErpTerminationGround",
    "status" "ErpEmploymentEventStatus" NOT NULL DEFAULT 'OPEN',
    "escalationReference" TEXT,
    "escalatedByUserId" TEXT,
    "escalatedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpEmploymentEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpEmploymentSubmission" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "submissionKind" "ErpSubmissionKind" NOT NULL,
    "correctsSubmissionId" TEXT,
    "contractVersionId" TEXT,
    "status" "ErpSubmissionStatus" NOT NULL DEFAULT 'DRAFT',
    "registerPayload" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "submitBy" DATE NOT NULL,
    "preparedByUserId" TEXT NOT NULL,
    "validatedAt" TIMESTAMP(3),
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "authorityId" TEXT,
    "handedOffByUserId" TEXT,
    "handedOffAt" TIMESTAMP(3),
    "portalReference" TEXT,
    "receivedOn" DATE,
    "protocolReference" TEXT,
    "protocolOn" DATE,
    "protocolSha256" TEXT,
    "resultRecordedAt" TIMESTAMP(3),
    "resultByUserId" TEXT,
    "outcomeCode" TEXT,
    "registerRefusalText" TEXT,
    "remediateBy" DATE,
    "employeeCopyOn" DATE,
    "employeeCopyByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpEmploymentSubmission_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpShift" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "shiftKind" "ErpShiftKind" NOT NULL,
    "shiftStatus" "ErpShiftStatus" NOT NULL DEFAULT 'RECORDED',
    "workedOn" DATE NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "breakMinutes" INTEGER NOT NULL,
    "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
    "plannedShiftId" TEXT,
    "recordedByUserId" TEXT NOT NULL,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "voidedByUserId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "commandId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpShift_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpAbsence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "absenceKind" "ErpAbsenceKind" NOT NULL,
    "absenceStatus" "ErpAbsenceStatus" NOT NULL DEFAULT 'REQUESTED',
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "workingDays" INTEGER NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "medicalCertificateRef" TEXT,
    "medicalNote" TEXT,
    "commandId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpAbsence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpLeaveEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "entryKind" "ErpLeaveEntryKind" NOT NULL,
    "days" INTEGER NOT NULL,
    "entryOn" DATE NOT NULL,
    "absenceId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpLeaveEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTimeMonthApproval" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "periodCode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "approvalStatus" "ErpTimeMonthStatus" NOT NULL DEFAULT 'APPROVED',
    "contentHash" TEXT NOT NULL,
    "approvedByUserId" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenCause" "ErpTimeReopenCause",
    "reopenedByUserId" TEXT,
    "reopenedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpTimeMonthApproval_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ErpTimeMonthLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "payCode" "ErpPayCode" NOT NULL,
    "minutes" INTEGER NOT NULL,
    "days" INTEGER NOT NULL,
    "adjustedMinutes" INTEGER NOT NULL DEFAULT 0,
    "adjustedDays" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ErpTimeMonthLine_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErpEmployment_tenantId_status_idx" ON "ErpEmployment"("tenantId", "status");
CREATE INDEX "ErpEmployment_tenantId_employeeId_idx" ON "ErpEmployment"("tenantId", "employeeId");
CREATE INDEX "ErpEmployment_tenantId_bookId_idx" ON "ErpEmployment"("tenantId", "bookId");
CREATE INDEX "ErpEmployment_tenantId_accountUserId_idx" ON "ErpEmployment"("tenantId", "accountUserId");
CREATE UNIQUE INDEX "ErpEmployment_tenantId_employmentNumber_key" ON "ErpEmployment"("tenantId", "employmentNumber");
CREATE UNIQUE INDEX "ErpEmployment_tenantId_createKey_key" ON "ErpEmployment"("tenantId", "createKey");
CREATE UNIQUE INDEX "ErpEmployeeStatutoryRecord_tenantId_employeeId_key" ON "ErpEmployeeStatutoryRecord"("tenantId", "employeeId");
CREATE UNIQUE INDEX "ErpEmployeeStatutoryRecord_tenantId_personalIdentifierHash_key" ON "ErpEmployeeStatutoryRecord"("tenantId", "personalIdentifierHash");
CREATE INDEX "ErpEmploymentContractVersion_tenantId_employmentId_effectiv_idx" ON "ErpEmploymentContractVersion"("tenantId", "employmentId", "effectiveFrom");
CREATE INDEX "ErpEmploymentContractVersion_tenantId_correctsVersionId_idx" ON "ErpEmploymentContractVersion"("tenantId", "correctsVersionId");
CREATE UNIQUE INDEX "ErpEmploymentContractVersion_employmentId_revision_key" ON "ErpEmploymentContractVersion"("employmentId", "revision");
CREATE UNIQUE INDEX "ErpEmploymentContractVersion_tenantId_commandId_key" ON "ErpEmploymentContractVersion"("tenantId", "commandId");
CREATE INDEX "ErpEmploymentEvent_tenantId_status_submitBy_idx" ON "ErpEmploymentEvent"("tenantId", "status", "submitBy");
CREATE INDEX "ErpEmploymentEvent_tenantId_employmentId_idx" ON "ErpEmploymentEvent"("tenantId", "employmentId");
CREATE INDEX "ErpEmploymentEvent_tenantId_contractVersionId_idx" ON "ErpEmploymentEvent"("tenantId", "contractVersionId");
CREATE INDEX "ErpEmploymentSubmission_tenantId_status_submitBy_idx" ON "ErpEmploymentSubmission"("tenantId", "status", "submitBy");
CREATE INDEX "ErpEmploymentSubmission_tenantId_employmentId_idx" ON "ErpEmploymentSubmission"("tenantId", "employmentId");
CREATE INDEX "ErpEmploymentSubmission_tenantId_contractVersionId_idx" ON "ErpEmploymentSubmission"("tenantId", "contractVersionId");
CREATE INDEX "ErpEmploymentSubmission_tenantId_correctsSubmissionId_idx" ON "ErpEmploymentSubmission"("tenantId", "correctsSubmissionId");
CREATE INDEX "ErpEmploymentSubmission_tenantId_authorityId_idx" ON "ErpEmploymentSubmission"("tenantId", "authorityId");
CREATE UNIQUE INDEX "ErpEmploymentSubmission_eventId_attempt_key" ON "ErpEmploymentSubmission"("eventId", "attempt");
CREATE INDEX "ErpShift_tenantId_employmentId_workedOn_idx" ON "ErpShift"("tenantId", "employmentId", "workedOn");
CREATE INDEX "ErpShift_tenantId_workedOn_idx" ON "ErpShift"("tenantId", "workedOn");
CREATE INDEX "ErpShift_tenantId_plannedShiftId_idx" ON "ErpShift"("tenantId", "plannedShiftId");
CREATE UNIQUE INDEX "ErpShift_tenantId_commandId_key" ON "ErpShift"("tenantId", "commandId");
CREATE INDEX "ErpAbsence_tenantId_employmentId_startsOn_idx" ON "ErpAbsence"("tenantId", "employmentId", "startsOn");
CREATE INDEX "ErpAbsence_tenantId_absenceStatus_startsOn_idx" ON "ErpAbsence"("tenantId", "absenceStatus", "startsOn");
CREATE UNIQUE INDEX "ErpAbsence_tenantId_commandId_key" ON "ErpAbsence"("tenantId", "commandId");
CREATE INDEX "ErpLeaveEntry_tenantId_employmentId_entryOn_idx" ON "ErpLeaveEntry"("tenantId", "employmentId", "entryOn");
CREATE INDEX "ErpLeaveEntry_tenantId_absenceId_idx" ON "ErpLeaveEntry"("tenantId", "absenceId");
CREATE UNIQUE INDEX "ErpLeaveEntry_absenceId_entryKind_key" ON "ErpLeaveEntry"("absenceId", "entryKind");
CREATE INDEX "ErpTimeMonthApproval_tenantId_periodCode_idx" ON "ErpTimeMonthApproval"("tenantId", "periodCode");
CREATE UNIQUE INDEX "ErpTimeMonthApproval_bookId_periodCode_revision_key" ON "ErpTimeMonthApproval"("bookId", "periodCode", "revision");
CREATE INDEX "ErpTimeMonthLine_tenantId_employmentId_idx" ON "ErpTimeMonthLine"("tenantId", "employmentId");
CREATE UNIQUE INDEX "ErpTimeMonthLine_approvalId_employmentId_payCode_key" ON "ErpTimeMonthLine"("approvalId", "employmentId", "payCode");

ALTER TABLE "ErpEmployment" ADD CONSTRAINT "ErpEmployment_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmployment" ADD CONSTRAINT "ErpEmployment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmployeeStatutoryRecord" ADD CONSTRAINT "ErpEmployeeStatutoryRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentContractVersion" ADD CONSTRAINT "ErpEmploymentContractVersion_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentContractVersion" ADD CONSTRAINT "ErpEmploymentContractVersion_correctsVersionId_fkey" FOREIGN KEY ("correctsVersionId") REFERENCES "ErpEmploymentContractVersion"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpEmploymentContractVersion" ADD CONSTRAINT "ErpEmploymentContractVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentEvent" ADD CONSTRAINT "ErpEmploymentEvent_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentEvent" ADD CONSTRAINT "ErpEmploymentEvent_contractVersionId_fkey" FOREIGN KEY ("contractVersionId") REFERENCES "ErpEmploymentContractVersion"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpEmploymentEvent" ADD CONSTRAINT "ErpEmploymentEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "ErpEmploymentEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_contractVersionId_fkey" FOREIGN KEY ("contractVersionId") REFERENCES "ErpEmploymentContractVersion"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_correctsSubmissionId_fkey" FOREIGN KEY ("correctsSubmissionId") REFERENCES "ErpEmploymentSubmission"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_authorityId_fkey" FOREIGN KEY ("authorityId") REFERENCES "ErpNapAuthority"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpShift" ADD CONSTRAINT "ErpShift_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpShift" ADD CONSTRAINT "ErpShift_plannedShiftId_fkey" FOREIGN KEY ("plannedShiftId") REFERENCES "ErpShift"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpShift" ADD CONSTRAINT "ErpShift_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpAbsence" ADD CONSTRAINT "ErpAbsence_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpAbsence" ADD CONSTRAINT "ErpAbsence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpLeaveEntry" ADD CONSTRAINT "ErpLeaveEntry_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpLeaveEntry" ADD CONSTRAINT "ErpLeaveEntry_absenceId_fkey" FOREIGN KEY ("absenceId") REFERENCES "ErpAbsence"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ErpLeaveEntry" ADD CONSTRAINT "ErpLeaveEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTimeMonthApproval" ADD CONSTRAINT "ErpTimeMonthApproval_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTimeMonthApproval" ADD CONSTRAINT "ErpTimeMonthApproval_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTimeMonthLine" ADD CONSTRAINT "ErpTimeMonthLine_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "ErpTimeMonthApproval"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTimeMonthLine" ADD CONSTRAINT "ErpTimeMonthLine_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ErpTimeMonthLine" ADD CONSTRAINT "ErpTimeMonthLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── Partial uniques ───────────────────────────────────────────────────────

-- One live employment per person, and one per linked account.
CREATE UNIQUE INDEX "ErpEmployment_live_employee_key" ON "ErpEmployment"("tenantId", "employeeId")
    WHERE "status" NOT IN ('ENDED', 'CANCELLED');
CREATE UNIQUE INDEX "ErpEmployment_live_account_key" ON "ErpEmployment"("tenantId", "accountUserId")
    WHERE "accountUserId" IS NOT NULL AND "status" NOT IN ('ENDED', 'CANCELLED');

-- One live hire, one live termination, one event per amended version.
CREATE UNIQUE INDEX "ErpEmploymentEvent_live_hire_key" ON "ErpEmploymentEvent"("employmentId")
    WHERE "eventKind" = 'HIRE' AND "status" <> 'CANCELLED';
CREATE UNIQUE INDEX "ErpEmploymentEvent_live_termination_key" ON "ErpEmploymentEvent"("employmentId")
    WHERE "eventKind" = 'TERMINATION' AND "status" <> 'CANCELLED';
CREATE UNIQUE INDEX "ErpEmploymentEvent_live_amendment_key" ON "ErpEmploymentEvent"("contractVersionId")
    WHERE "eventKind" = 'AMENDMENT' AND "status" <> 'CANCELLED';

-- One record under way per event: an unknown or unproven one blocks another.
CREATE UNIQUE INDEX "ErpEmploymentSubmission_open_key" ON "ErpEmploymentSubmission"("eventId")
    WHERE "status" NOT IN ('ACCEPTED', 'REJECTED', 'CANCELLED');

-- One opening balance per employment, one approval in force per month.
CREATE UNIQUE INDEX "ErpLeaveEntry_opening_key" ON "ErpLeaveEntry"("employmentId")
    WHERE "entryKind" = 'OPENING';
CREATE UNIQUE INDEX "ErpTimeMonthApproval_in_force_key" ON "ErpTimeMonthApproval"("bookId", "periodCode")
    WHERE "approvalStatus" = 'APPROVED';

-- A planned shift is confirmed by one worked shift that counts.
CREATE UNIQUE INDEX "ErpShift_confirmed_once_key" ON "ErpShift"("plannedShiftId")
    WHERE "plannedShiftId" IS NOT NULL AND "shiftStatus" <> 'VOIDED';

-- ─── No two shifts, and no two absences, at the same time ──────────────────

ALTER TABLE "ErpShift" ADD CONSTRAINT "ErpShift_no_overlap" EXCLUDE USING gist (
    "employmentId" WITH =, "shiftKind" WITH =, tsrange("startsAt", "endsAt", '[)') WITH &&
) WHERE ("shiftStatus" <> 'VOIDED');
ALTER TABLE "ErpAbsence" ADD CONSTRAINT "ErpAbsence_no_overlap" EXCLUDE USING gist (
    "employmentId" WITH =, daterange("startsOn", "endsOn", '[]') WITH &&
) WHERE ("absenceStatus" IN ('REQUESTED', 'APPROVED'));

-- ─── Shapes ────────────────────────────────────────────────────────────────

ALTER TABLE "ErpEmployment" ADD CONSTRAINT "ErpEmployment_shape" CHECK (
    "version" >= 1
    AND "employmentNumber" ~ '^E-[0-9]{4,}$'
    AND ("status" <> 'ACTIVE' OR "actualStartOn" IS NOT NULL)
    AND ("status" <> 'READY_TO_START' OR ("registeredStartOn" IS NOT NULL AND "actualStartOn" IS NULL))
    AND ("status" <> 'ENDED' OR "endedOn" IS NOT NULL)
    AND ("status" NOT IN ('PREPARING', 'CANCELLED') OR "actualStartOn" IS NULL)
    AND ("status" <> 'CANCELLED' OR "endedOn" IS NULL)
    -- Only a hire the register holds is ended; before that it is cancelled.
    AND ("status" <> 'PREPARING' OR "endedOn" IS NULL OR "registeredStartOn" IS NOT NULL)
    AND ("actualStartOn" IS NULL OR ("registeredStartOn" IS NOT NULL AND "actualStartOn" >= "registeredStartOn"))
    AND ("endedOn" IS NULL OR "actualStartOn" IS NULL OR "endedOn" >= "actualStartOn")
    AND (("restrictedAt" IS NULL) = ("restrictionBasis" IS NULL))
    AND ("restrictedByUserId" IS NULL OR "restrictedAt" IS NOT NULL)
);

ALTER TABLE "ErpEmploymentContractVersion" ADD CONSTRAINT "ErpEmploymentContractVersion_shape" CHECK (
    "revision" >= 1
    AND (("changeKind" = 'CORRECTION') = ("correctsVersionId" IS NOT NULL))
    AND (("changeKind" = 'INITIAL') = ("revision" = 1))
    AND "effectiveFrom" >= "signedOn"
    AND (("contractBasis" = 'FIXED_TERM') = ("termEndsOn" IS NOT NULL))
    AND ("termEndsOn" IS NULL OR "termEndsOn" >= "effectiveFrom")
    AND "occupationCode" ~ '^[0-9]{8}$'
    AND cardinality("workDays") BETWEEN 1 AND 7
    AND "workDays" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
    AND "dailyMinutes" BETWEEN 60 AND 720
    AND "startMinute" BETWEEN 0 AND 1439
    AND "breakMinutes" BETWEEN 0 AND 240
    AND "annualLeaveDays" BETWEEN 20 AND 120
    AND "salaryCurrency" ~ '^[A-Z]{3}$'
);

ALTER TABLE "ErpEmploymentEvent" ADD CONSTRAINT "ErpEmploymentEvent_shape" CHECK (
    "version" >= 1
    AND (("eventKind" = 'TERMINATION') = ("contractVersionId" IS NULL))
    AND (("eventKind" = 'TERMINATION') = ("terminationGround" IS NOT NULL))
    AND "submitBy" > "occurredOn"
    AND (("escalationReference" IS NULL) = ("escalatedAt" IS NULL))
    AND (("escalationReference" IS NULL) = ("escalatedByUserId" IS NULL))
);

ALTER TABLE "ErpEmploymentSubmission" ADD CONSTRAINT "ErpEmploymentSubmission_shape" CHECK (
    "attempt" >= 1 AND "version" >= 1
    AND (("submissionKind" = 'INITIAL') = ("correctsSubmissionId" IS NULL))
    AND (("approvedByUserId" IS NULL) = ("approvedAt" IS NULL))
    AND ("approvedByUserId" IS NULL OR "approvedByUserId" <> "preparedByUserId")
    AND (("handedOffAt" IS NULL) = ("authorityId" IS NULL))
    AND (("handedOffAt" IS NULL) = ("handedOffByUserId" IS NULL))
    AND ("status" <> 'VALIDATED' OR "validatedAt" IS NOT NULL)
    AND ("status" <> 'APPROVED' OR ("validatedAt" IS NOT NULL AND "approvedAt" IS NOT NULL))
    AND ("status" NOT IN ('READY', 'DISPATCHING', 'RECEIVED', 'AWAITING_EVIDENCE', 'UNKNOWN', 'ACCEPTED', 'REJECTED')
         OR ("approvedAt" IS NOT NULL AND "handedOffAt" IS NOT NULL))
    AND ("status" NOT IN ('RECEIVED', 'AWAITING_EVIDENCE', 'ACCEPTED', 'REJECTED')
         OR ("portalReference" IS NOT NULL AND "receivedOn" IS NOT NULL))
    -- Registered means the protocol is held, never that something was uploaded.
    AND ("status" NOT IN ('ACCEPTED', 'REJECTED')
         OR ("protocolReference" IS NOT NULL AND "protocolOn" IS NOT NULL AND "protocolSha256" IS NOT NULL
             AND "resultRecordedAt" IS NOT NULL AND "resultByUserId" IS NOT NULL))
    AND ("protocolSha256" IS NULL OR "protocolSha256" ~ '^[0-9a-f]{64}$')
    AND ("status" <> 'REJECTED' OR ("outcomeCode" IS NOT NULL AND "remediateBy" IS NOT NULL))
    AND ("remediateBy" IS NULL OR "status" = 'REJECTED')
    AND ("employeeCopyOn" IS NULL OR "status" = 'ACCEPTED')
    AND (("employeeCopyOn" IS NULL) = ("employeeCopyByUserId" IS NULL))
);

ALTER TABLE "ErpShift" ADD CONSTRAINT "ErpShift_shape" CHECK (
    "version" >= 1
    AND "endsAt" > "startsAt" AND "endsAt" <= "startsAt" + interval '24 hours'
    AND "breakMinutes" >= 0
    AND "breakMinutes" * interval '1 minute' < "endsAt" - "startsAt"
    AND "overtimeMinutes" >= 0
    AND ("shiftKind" = 'WORKED' OR ("overtimeMinutes" = 0 AND "plannedShiftId" IS NULL))
    AND (("approvedAt" IS NULL) = ("approvedByUserId" IS NULL))
    AND ("shiftStatus" <> 'APPROVED' OR "approvedAt" IS NOT NULL)
    AND (("shiftStatus" = 'VOIDED') = ("voidedAt" IS NOT NULL))
    AND (("voidedAt" IS NULL) = ("voidedByUserId" IS NULL))
);

ALTER TABLE "ErpAbsence" ADD CONSTRAINT "ErpAbsence_shape" CHECK (
    "version" >= 1
    AND "endsOn" >= "startsOn"
    AND "workingDays" >= 0
    AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
    AND ("absenceStatus" NOT IN ('APPROVED', 'REJECTED') OR "decidedAt" IS NOT NULL)
    AND (("absenceStatus" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
    AND (("cancelledAt" IS NULL) = ("cancelledByUserId" IS NULL))
    AND ("absenceKind" = 'SICKNESS' OR ("medicalCertificateRef" IS NULL AND "medicalNote" IS NULL))
    AND ("absenceKind" = 'SICKNESS' OR "decidedByUserId" IS NULL OR "decidedByUserId" <> "requestedByUserId")
);

ALTER TABLE "ErpLeaveEntry" ADD CONSTRAINT "ErpLeaveEntry_shape" CHECK (
    (("entryKind" = 'OPENING') = ("absenceId" IS NULL))
    AND CASE "entryKind" WHEN 'TAKEN' THEN "days" < 0 WHEN 'RETURNED' THEN "days" > 0 ELSE "days" >= 0 END
);

ALTER TABLE "ErpTimeMonthApproval" ADD CONSTRAINT "ErpTimeMonthApproval_shape" CHECK (
    "revision" >= 1 AND "version" >= 1
    AND "periodCode" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND "contentHash" ~ '^[0-9a-f]{64}$'
    AND (("approvalStatus" = 'REOPENED') = ("reopenedAt" IS NOT NULL))
    AND (("reopenedAt" IS NULL) = ("reopenedByUserId" IS NULL))
    AND (("reopenedAt" IS NULL) = ("reopenCause" IS NULL))
);

ALTER TABLE "ErpTimeMonthLine" ADD CONSTRAINT "ErpTimeMonthLine_shape" CHECK ("minutes" >= 0 AND "days" >= 0);

-- ─── Rules shared by the guards below ──────────────────────────────────────

-- Whether an update only re-wraps encrypted columns, as the key rotation
-- sweeps do, every other column as it was: any ciphertext to the workspace's
-- key (`v2:`), or a master-key value (`v1:`) to the new master key. A `v1:` row
-- refused here would be unreadable once the old master key is retired.
CREATE OR REPLACE FUNCTION erp_hr_only_rewraps(o jsonb, n jsonb, cols text[]) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    c text;
BEGIN
    IF (o - cols) IS DISTINCT FROM (n - cols) THEN
        RETURN false;
    END IF;
    FOREACH c IN ARRAY cols LOOP
        IF (o ->> c) IS DISTINCT FROM (n ->> c)
           AND NOT COALESCE(((o ->> c) ~ '^v[12]:' AND (n ->> c) ~ '^v2:')
                         OR ((o ->> c) ~ '^v1:' AND (n ->> c) ~ '^v1:'), false) THEN
            RETURN false;
        END IF;
    END LOOP;
    RETURN true;
END;
$$;

-- Every row of an employment is in the employment's workspace.
CREATE OR REPLACE FUNCTION erp_hr_child_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_HR_CROSS_TENANT: the employment is not in this workspace';
    END IF;
    RETURN NEW;
END;
$$;
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpEmploymentContractVersion', 'ErpEmploymentEvent', 'ErpEmploymentSubmission',
                             'ErpShift', 'ErpAbsence', 'ErpLeaveEntry', 'ErpTimeMonthLine'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS erp_hr_child_guard ON %I', t);
        EXECUTE format('CREATE TRIGGER erp_hr_child_guard BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION erp_hr_child_guard()', t);
    END LOOP;
END
$$;

-- Refuses a change to days inside a month whose time is approved. Everything
-- that writes time or approves a month takes this one lock first, so an
-- approval never misses a row that was being written.
CREATE OR REPLACE FUNCTION erp_hr_refuse_approved_days(employment text, first_day date, last_day date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    e RECORD;
BEGIN
    SELECT "tenantId", "bookId" INTO e FROM "ErpEmployment" WHERE "id" = employment;
    PERFORM pg_advisory_xact_lock(hashtext('erp-time-month:' || e."tenantId" || ':' || e."bookId"));
    PERFORM 1 FROM "ErpTimeMonthApproval"
      WHERE "bookId" = e."bookId" AND "approvalStatus" = 'APPROVED'
        AND "periodCode" >= to_char(first_day, 'YYYY-MM')
        AND (last_day IS NULL OR "periodCode" <= to_char(last_day, 'YYYY-MM'));
    IF FOUND THEN
        RAISE EXCEPTION 'ERP_TIME_MONTH_APPROVED: the month is approved for payroll; reopen it first';
    END IF;
END;
$$;

-- ─── Employment ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_employment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PREPARING' OR NEW."registeredStartOn" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_EMPLOYMENT_STEP: an employment starts in preparation';
        END IF;
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_HR_CROSS_TENANT: the book is not in this workspace';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."bookId" IS DISTINCT FROM OLD."bookId"
       OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
       OR NEW."employmentNumber" IS DISTINCT FROM OLD."employmentNumber"
       OR NEW."timeZone" IS DISTINCT FROM OLD."timeZone"
       OR NEW."createKey" IS DISTINCT FROM OLD."createKey"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_FIXED: whose employment it is, and with whom, never changes';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_FIXED: a change names the version it read';
    END IF;
    IF OLD."restrictedAt" IS NOT NULL
       AND (NEW."restrictedAt" IS DISTINCT FROM OLD."restrictedAt"
            OR NEW."restrictionBasis" IS DISTINCT FROM OLD."restrictionBasis"
            OR NEW."restrictedByUserId" IS DISTINCT FROM OLD."restrictedByUserId") THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_RESTRICTED: a restriction is never lifted';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
       AND NOT ((OLD."status" = 'PREPARING' AND NEW."status" IN ('READY_TO_START', 'CANCELLED'))
             OR (OLD."status" = 'PREPARING' AND NEW."status" = 'ENDED' AND OLD."registeredStartOn" IS NOT NULL)
             OR (OLD."status" = 'READY_TO_START' AND NEW."status" IN ('ACTIVE', 'ENDED'))
             OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'ENDED')) THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_STEP: an employment moves only forward';
    END IF;
    IF OLD."status" IN ('ENDED', 'CANCELLED')
       AND (NEW."scheduledStartOn", NEW."registeredStartOn", NEW."actualStartOn", NEW."endedOn")
           IS DISTINCT FROM (OLD."scheduledStartOn", OLD."registeredStartOn", OLD."actualStartOn", OLD."endedOn") THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_FIXED: a finished employment keeps its dates';
    END IF;
    IF OLD."actualStartOn" IS NOT NULL AND NEW."actualStartOn" IS DISTINCT FROM OLD."actualStartOn" THEN
        RAISE EXCEPTION 'ERP_EMPLOYMENT_FIXED: a recorded start is never changed';
    END IF;

    -- The start the register holds comes from an accepted hire record.
    IF NEW."registeredStartOn" IS DISTINCT FROM OLD."registeredStartOn" OR
       (NEW."status" = 'READY_TO_START' AND OLD."status" = 'PREPARING') THEN
        PERFORM 1 FROM "ErpEmploymentSubmission" s JOIN "ErpEmploymentEvent" ev ON ev."id" = s."eventId"
          WHERE s."employmentId" = NEW."id" AND ev."eventKind" = 'HIRE' AND s."status" = 'ACCEPTED';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_START_NEEDS_REGISTRATION: no accepted hire record';
        END IF;
    END IF;
    -- Ready to start: the protocol is held and the employee has their copy.
    IF NEW."status" = 'READY_TO_START' AND OLD."status" = 'PREPARING' THEN
        PERFORM 1 FROM "ErpEmploymentSubmission" s JOIN "ErpEmploymentEvent" ev ON ev."id" = s."eventId"
          WHERE s."employmentId" = NEW."id" AND ev."eventKind" = 'HIRE' AND s."status" = 'ACCEPTED'
            AND s."protocolSha256" IS NOT NULL AND s."employeeCopyOn" IS NOT NULL;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_START_NEEDS_REGISTRATION: the employee has no copy of the registration protocol';
        END IF;
    END IF;
    -- A registered hire is ended, never cancelled.
    IF NEW."status" = 'CANCELLED' AND OLD."status" <> 'CANCELLED' THEN
        PERFORM 1 FROM "ErpEmploymentSubmission" WHERE "employmentId" = NEW."id" AND "status" = 'ACCEPTED';
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_EMPLOYMENT_STEP: a registered employment is terminated, not cancelled';
        END IF;
    END IF;
    IF NEW."endedOn" IS DISTINCT FROM OLD."endedOn" OR (NEW."status" = 'ENDED' AND OLD."status" <> 'ENDED') THEN
        PERFORM 1 FROM "ErpEmploymentEvent"
          WHERE "employmentId" = NEW."id" AND "eventKind" = 'TERMINATION' AND "status" <> 'CANCELLED'
            AND (NEW."endedOn" IS NULL OR "effectiveOn" = NEW."endedOn");
        IF NEW."endedOn" IS NULL THEN
            IF FOUND THEN
                RAISE EXCEPTION 'ERP_EMPLOYMENT_STEP: the recorded termination stands';
            END IF;
        ELSIF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_EMPLOYMENT_STEP: an employment ends on its recorded termination';
        END IF;
        -- An end date that is set, moved or cleared changes which days count, so
        -- no month from the day after the earlier end may be approved. Closing
        -- the employment on the day it already has changes nothing.
        IF NEW."endedOn" IS DISTINCT FROM OLD."endedOn" THEN
            PERFORM erp_hr_refuse_approved_days(NEW."id", LEAST(OLD."endedOn", NEW."endedOn") + 1, NULL);
        END IF;
    END IF;
    IF NEW."actualStartOn" IS NOT NULL AND OLD."actualStartOn" IS NULL THEN
        PERFORM erp_hr_refuse_approved_days(NEW."id", NEW."actualStartOn", NULL);
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_employment_guard ON "ErpEmployment";
CREATE TRIGGER erp_employment_guard BEFORE INSERT OR UPDATE ON "ErpEmployment"
    FOR EACH ROW EXECUTE FUNCTION erp_employment_guard();

CREATE OR REPLACE FUNCTION erp_statutory_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['statutoryName', 'personalIdentifier', 'bankIban']) THEN
        RETURN NEW;
    END IF;
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
       OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_STATUTORY_FIXED: a statutory record belongs to one person, and a change names the version it read';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_statutory_record_guard ON "ErpEmployeeStatutoryRecord";
CREATE TRIGGER erp_statutory_record_guard BEFORE UPDATE ON "ErpEmployeeStatutoryRecord"
    FOR EACH ROW EXECUTE FUNCTION erp_statutory_record_guard();

CREATE OR REPLACE FUNCTION erp_contract_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_revision integer;
    corrected RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['baseSalary']) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'ERP_CONTRACT_WRITTEN_ONCE: a contract version is never changed; add an amendment or a correction';
    END IF;
    SELECT COALESCE(max("revision"), 0) INTO last_revision
      FROM "ErpEmploymentContractVersion" WHERE "employmentId" = NEW."employmentId";
    IF NEW."revision" <> last_revision + 1 THEN
        RAISE EXCEPTION 'ERP_CONTRACT_WRITTEN_ONCE: contract versions are numbered in order';
    END IF;
    IF NEW."changeKind" = 'CORRECTION' THEN
        SELECT * INTO corrected FROM "ErpEmploymentContractVersion"
          WHERE "id" = NEW."correctsVersionId" AND "employmentId" = NEW."employmentId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_CONTRACT_WRITTEN_ONCE: a correction names a version of the same employment';
        END IF;
        PERFORM 1 FROM "ErpEmploymentContractVersion" WHERE "correctsVersionId" = NEW."correctsVersionId";
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_CONTRACT_WRITTEN_ONCE: that version was already corrected; correct the correction';
        END IF;
        -- A correction that leaves the working time as it was may reach back
        -- into approved months; one that changes it may not.
        IF (corrected."effectiveFrom", corrected."termEndsOn", corrected."workDays", corrected."dailyMinutes", corrected."startMinute", corrected."breakMinutes")
           IS NOT DISTINCT FROM (NEW."effectiveFrom", NEW."termEndsOn", NEW."workDays", NEW."dailyMinutes", NEW."startMinute", NEW."breakMinutes") THEN
            RETURN NEW;
        END IF;
        PERFORM erp_hr_refuse_approved_days(NEW."employmentId", LEAST(NEW."effectiveFrom", corrected."effectiveFrom"), NULL);
        RETURN NEW;
    END IF;
    PERFORM erp_hr_refuse_approved_days(NEW."employmentId", NEW."effectiveFrom", NULL);
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_contract_version_guard ON "ErpEmploymentContractVersion";
CREATE TRIGGER erp_contract_version_guard BEFORE INSERT OR UPDATE ON "ErpEmploymentContractVersion"
    FOR EACH ROW EXECUTE FUNCTION erp_contract_version_guard();

-- ─── Events and register records ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_employment_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'OPEN' OR NEW."correctBy" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_EVENT_STEP: an event starts open';
        END IF;
        IF NEW."contractVersionId" IS NOT NULL THEN
            PERFORM 1 FROM "ErpEmploymentContractVersion"
              WHERE "id" = NEW."contractVersionId" AND "employmentId" = NEW."employmentId";
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_FIXED: an event is about its own employment''s contract';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'correctBy', 'escalationReference', 'escalatedByUserId', 'escalatedAt', 'version', 'updatedAt'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'correctBy', 'escalationReference', 'escalatedByUserId', 'escalatedAt', 'version', 'updatedAt'])
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_EVENT_FIXED: an event''s kind, dates and deadline never change';
    END IF;
    -- A correction is owed only on what the register already accepted.
    IF NEW."correctBy" IS NOT NULL AND NEW."status" <> 'REGISTERED' THEN
        RAISE EXCEPTION 'ERP_EVENT_STEP: only a registered event is owed a correction';
    END IF;
    IF OLD."escalationReference" IS NOT NULL
       AND (NEW."escalationReference", NEW."escalatedByUserId", NEW."escalatedAt")
           IS DISTINCT FROM (OLD."escalationReference", OLD."escalatedByUserId", OLD."escalatedAt") THEN
        RAISE EXCEPTION 'ERP_EVENT_FIXED: an escalation is recorded once';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
        IF OLD."status" <> 'OPEN' THEN
            RAISE EXCEPTION 'ERP_EVENT_STEP: a settled event is final';
        END IF;
        IF NEW."status" = 'REGISTERED' THEN
            PERFORM 1 FROM "ErpEmploymentSubmission" WHERE "eventId" = NEW."id" AND "status" = 'ACCEPTED';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_STEP: an event is registered by an accepted record';
            END IF;
        ELSE
            -- A record that reached the register, or may have, is not undone here.
            PERFORM 1 FROM "ErpEmploymentSubmission"
              WHERE "eventId" = NEW."id" AND "status" NOT IN ('REJECTED', 'CANCELLED');
            IF FOUND THEN
                RAISE EXCEPTION 'ERP_EVENT_STEP: an event with a record under way or accepted is not cancelled';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_employment_event_guard ON "ErpEmploymentEvent";
CREATE TRIGGER erp_employment_event_guard BEFORE INSERT OR UPDATE ON "ErpEmploymentEvent"
    FOR EACH ROW EXECUTE FUNCTION erp_employment_event_guard();

CREATE OR REPLACE FUNCTION erp_employment_submission_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ev RECORD;
    prior RECORD;
    a RECORD;
    book_taxpayer text;
    last_attempt integer;
    moving constant text[] := ARRAY['status', 'validatedAt', 'approvedByUserId', 'approvedAt', 'authorityId',
        'handedOffByUserId', 'handedOffAt', 'portalReference', 'receivedOn', 'protocolReference', 'protocolOn',
        'protocolSha256', 'resultRecordedAt', 'resultByUserId', 'outcomeCode', 'registerRefusalText', 'remediateBy',
        'employeeCopyOn', 'employeeCopyByUserId', 'version', 'updatedAt'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT * INTO ev FROM "ErpEmploymentEvent" WHERE "id" = NEW."eventId" AND "employmentId" = NEW."employmentId";
        IF NOT FOUND OR ev."status" = 'CANCELLED' THEN
            RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: a record is prepared for a live event of its employment';
        END IF;
        IF NEW."status" <> 'DRAFT' THEN
            RAISE EXCEPTION 'ERP_SUBMISSION_STEP: a record starts as a draft';
        END IF;
        SELECT COALESCE(max("attempt"), 0) INTO last_attempt FROM "ErpEmploymentSubmission" WHERE "eventId" = NEW."eventId";
        IF NEW."attempt" <> last_attempt + 1 THEN
            RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: attempts are numbered in order';
        END IF;
        IF NEW."correctsSubmissionId" IS NOT NULL THEN
            SELECT * INTO prior FROM "ErpEmploymentSubmission" WHERE "id" = NEW."correctsSubmissionId" AND "eventId" = NEW."eventId";
            IF NOT FOUND
               OR (NEW."submissionKind" = 'REMEDIATION' AND prior."status" <> 'REJECTED')
               OR (NEW."submissionKind" = 'CORRECTION' AND prior."status" <> 'ACCEPTED') THEN
                RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: a remediation answers a refused record, a correction an accepted one';
            END IF;
        ELSE
            PERFORM 1 FROM "ErpEmploymentSubmission" WHERE "eventId" = NEW."eventId" AND "status" IN ('ACCEPTED', 'REJECTED');
            IF FOUND THEN
                RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: after a result, a new record names the one it answers';
            END IF;
        END IF;
        -- Amendments and terminations are about a registered employment.
        IF ev."eventKind" <> 'HIRE' THEN
            PERFORM 1 FROM "ErpEmploymentSubmission" s JOIN "ErpEmploymentEvent" h ON h."id" = s."eventId"
              WHERE s."employmentId" = NEW."employmentId" AND h."eventKind" = 'HIRE' AND s."status" = 'ACCEPTED';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_SUBMISSION_NEEDS_REGISTERED_HIRE: the hire is not registered yet';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['registerPayload', 'registerRefusalText']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: a prepared record is never changed; prepare another';
    END IF;
    -- What an earlier step recorded stays.
    IF (OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt", NEW."approvedByUserId") IS DISTINCT FROM (OLD."approvedAt", OLD."approvedByUserId"))
       OR (OLD."handedOffAt" IS NOT NULL AND (NEW."handedOffAt", NEW."handedOffByUserId", NEW."authorityId")
           IS DISTINCT FROM (OLD."handedOffAt", OLD."handedOffByUserId", OLD."authorityId"))
       OR (OLD."portalReference" IS NOT NULL AND (NEW."portalReference", NEW."receivedOn")
           IS DISTINCT FROM (OLD."portalReference", OLD."receivedOn"))
       OR (OLD."status" IN ('ACCEPTED', 'REJECTED')
           AND (to_jsonb(NEW) - ARRAY['employeeCopyOn', 'employeeCopyByUserId', 'version', 'updatedAt'])
               IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['employeeCopyOn', 'employeeCopyByUserId', 'version', 'updatedAt']))
       OR (OLD."status" = 'CANCELLED')
       OR (OLD."employeeCopyOn" IS NOT NULL AND (NEW."employeeCopyOn", NEW."employeeCopyByUserId")
           IS DISTINCT FROM (OLD."employeeCopyOn", OLD."employeeCopyByUserId")) THEN
        RAISE EXCEPTION 'ERP_SUBMISSION_FIXED: what a step recorded is never rewritten';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
        -- DISPATCHING is direct submission, which is off (U17): no way in.
        IF NOT ((OLD."status" = 'DRAFT' AND NEW."status" IN ('VALIDATED', 'CANCELLED'))
             OR (OLD."status" = 'VALIDATED' AND NEW."status" IN ('APPROVED', 'CANCELLED'))
             OR (OLD."status" = 'APPROVED' AND NEW."status" IN ('READY', 'CANCELLED'))
             OR (OLD."status" = 'READY' AND NEW."status" IN ('RECEIVED', 'UNKNOWN', 'CANCELLED'))
             OR (OLD."status" = 'UNKNOWN' AND NEW."status" IN ('RECEIVED', 'CANCELLED'))
             OR (OLD."status" = 'RECEIVED' AND NEW."status" IN ('ACCEPTED', 'REJECTED', 'AWAITING_EVIDENCE'))
             OR (OLD."status" = 'AWAITING_EVIDENCE' AND NEW."status" IN ('ACCEPTED', 'REJECTED'))) THEN
            RAISE EXCEPTION 'ERP_SUBMISSION_STEP: a record moves one step at a time';
        END IF;
        IF NEW."status" = 'READY' THEN
            SELECT "status", "validFrom", "validTo", "services", "taxpayerId" INTO a
              FROM "ErpNapAuthority" WHERE "id" = NEW."authorityId" AND "tenantId" = NEW."tenantId";
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_NAP_AUTHORITY_NOT_LIVE: a handoff needs an active authority for this service and taxpayer';
            END IF;
            SELECT b."taxpayerId" INTO book_taxpayer
              FROM "ErpEmployment" e JOIN "ErpBook" b ON b."id" = e."bookId" WHERE e."id" = NEW."employmentId";
            IF a."status" IS DISTINCT FROM 'ACTIVE'
               OR current_date < a."validFrom" OR current_date > a."validTo"
               OR NOT ('EMPLOYMENT_REGISTER' = ANY (a."services"))
               OR a."taxpayerId" IS DISTINCT FROM book_taxpayer THEN
                RAISE EXCEPTION 'ERP_NAP_AUTHORITY_NOT_LIVE: a handoff needs an active authority for this service and taxpayer';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_employment_submission_guard ON "ErpEmploymentSubmission";
CREATE TRIGGER erp_employment_submission_guard BEFORE INSERT OR UPDATE ON "ErpEmploymentSubmission"
    FOR EACH ROW EXECUTE FUNCTION erp_employment_submission_guard();

-- ─── Attendance and leave ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_shift_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    e RECORD;
BEGIN
    PERFORM erp_hr_refuse_approved_days(NEW."employmentId", NEW."workedOn", NEW."workedOn");
    SELECT "status", "registeredStartOn", "actualStartOn", "endedOn", "timeZone", "accountUserId" INTO e
      FROM "ErpEmployment" WHERE "id" = NEW."employmentId";
    IF TG_OP = 'INSERT' THEN
        IF NEW."shiftStatus" <> 'RECORDED' THEN
            RAISE EXCEPTION 'ERP_SHIFT_STEP: a shift is recorded before it is approved';
        END IF;
        IF NEW."workedOn" IS DISTINCT FROM ((NEW."startsAt" AT TIME ZONE 'UTC') AT TIME ZONE e."timeZone")::date THEN
            RAISE EXCEPTION 'ERP_SHIFT_DAY: a shift belongs to the local day it starts';
        END IF;
        -- No plan before the hire is registered and in the employee's hands,
        -- no work before the recorded start, neither after the end.
        IF e."status" NOT IN ('READY_TO_START', 'ACTIVE', 'ENDED')
           OR (NEW."shiftKind" = 'WORKED' AND (e."actualStartOn" IS NULL OR NEW."workedOn" < e."actualStartOn"))
           OR NEW."workedOn" < e."registeredStartOn"
           OR (e."endedOn" IS NOT NULL AND NEW."workedOn" > e."endedOn") THEN
            RAISE EXCEPTION 'ERP_TIME_OUTSIDE_EMPLOYMENT: the day is outside the employment';
        END IF;
        IF NEW."plannedShiftId" IS NOT NULL THEN
            PERFORM 1 FROM "ErpShift" WHERE "id" = NEW."plannedShiftId" AND "tenantId" = NEW."tenantId" AND "employmentId" = NEW."employmentId"
                AND "shiftKind" = 'PLANNED' AND "shiftStatus" = 'RECORDED' AND "workedOn" = NEW."workedOn";
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_SHIFT_PLAN: a worked shift confirms a planned one of its own person and day';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['shiftStatus', 'approvedByUserId', 'approvedAt', 'voidedByUserId', 'voidedAt', 'version', 'updatedAt'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['shiftStatus', 'approvedByUserId', 'approvedAt', 'voidedByUserId', 'voidedAt', 'version', 'updatedAt'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt", NEW."approvedByUserId") IS DISTINCT FROM (OLD."approvedAt", OLD."approvedByUserId")) THEN
        RAISE EXCEPTION 'ERP_SHIFT_FIXED: a recorded shift is voided and recorded again, never changed';
    END IF;
    IF NOT ((OLD."shiftStatus" = 'RECORDED' AND NEW."shiftStatus" IN ('APPROVED', 'VOIDED'))
         OR (OLD."shiftStatus" = 'APPROVED' AND NEW."shiftStatus" = 'VOIDED')) THEN
        RAISE EXCEPTION 'ERP_SHIFT_STEP: a shift is approved once and voided once';
    END IF;
    IF NEW."shiftStatus" = 'APPROVED' AND NEW."approvedByUserId" = e."accountUserId" THEN
        RAISE EXCEPTION 'ERP_TIME_SELF_APPROVAL: nobody approves their own time';
    END IF;
    IF NEW."shiftStatus" = 'APPROVED' AND NEW."plannedShiftId" IS NOT NULL AND NEW."approvedByUserId" = NEW."recordedByUserId" THEN
        RAISE EXCEPTION 'ERP_TIME_SELF_APPROVAL: somebody else approves a shift confirmed from the plan';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_shift_guard ON "ErpShift";
CREATE TRIGGER erp_shift_guard BEFORE INSERT OR UPDATE ON "ErpShift"
    FOR EACH ROW EXECUTE FUNCTION erp_shift_guard();

CREATE OR REPLACE FUNCTION erp_absence_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    e RECORD;
    medical constant text[] := ARRAY['medicalCertificateRef', 'medicalNote'];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), medical) THEN
            RETURN NEW;
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_ABSENCE_FIXED: a change names the version it read';
        END IF;
        -- A certificate may arrive after the month was approved.
        IF (to_jsonb(NEW) - medical - ARRAY['version', 'updatedAt']) IS NOT DISTINCT FROM (to_jsonb(OLD) - medical - ARRAY['version', 'updatedAt']) THEN
            RETURN NEW;
        END IF;
    END IF;
    PERFORM erp_hr_refuse_approved_days(NEW."employmentId", NEW."startsOn", NEW."endsOn");
    SELECT "status", "registeredStartOn", "actualStartOn", "endedOn", "accountUserId" INTO e
      FROM "ErpEmployment" WHERE "id" = NEW."employmentId";
    IF TG_OP = 'INSERT' THEN
        IF NOT (NEW."absenceStatus" = 'REQUESTED' AND NEW."absenceKind" <> 'SICKNESS'
             OR NEW."absenceStatus" = 'APPROVED' AND NEW."absenceKind" = 'SICKNESS') THEN
            RAISE EXCEPTION 'ERP_ABSENCE_STEP: leave is requested first; sickness is recorded';
        END IF;
        IF e."status" NOT IN ('READY_TO_START', 'ACTIVE', 'ENDED')
           OR NEW."startsOn" < COALESCE(e."actualStartOn", e."registeredStartOn")
           OR (e."endedOn" IS NOT NULL AND NEW."endsOn" > e."endedOn") THEN
            RAISE EXCEPTION 'ERP_TIME_OUTSIDE_EMPLOYMENT: the days are outside the employment';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['absenceStatus', 'decidedByUserId', 'decidedAt', 'cancelledByUserId', 'cancelledAt', 'version', 'updatedAt'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['absenceStatus', 'decidedByUserId', 'decidedAt', 'cancelledByUserId', 'cancelledAt', 'version', 'updatedAt'])
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt", NEW."decidedByUserId") IS DISTINCT FROM (OLD."decidedAt", OLD."decidedByUserId")) THEN
        RAISE EXCEPTION 'ERP_ABSENCE_FIXED: an absence''s kind and days never change; cancel it and record it again';
    END IF;
    IF NOT ((OLD."absenceStatus" = 'REQUESTED' AND NEW."absenceStatus" IN ('APPROVED', 'REJECTED', 'CANCELLED'))
         OR (OLD."absenceStatus" = 'APPROVED' AND NEW."absenceStatus" = 'CANCELLED')) THEN
        RAISE EXCEPTION 'ERP_ABSENCE_STEP: an absence is decided once and cancelled once';
    END IF;
    IF NEW."absenceStatus" IN ('APPROVED', 'REJECTED') AND NEW."decidedByUserId" = e."accountUserId" THEN
        RAISE EXCEPTION 'ERP_TIME_SELF_APPROVAL: nobody decides their own leave';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_absence_guard ON "ErpAbsence";
CREATE TRIGGER erp_absence_guard BEFORE INSERT OR UPDATE ON "ErpAbsence"
    FOR EACH ROW EXECUTE FUNCTION erp_absence_guard();

-- The ledger follows the absence: what was taken is what was approved, and it
-- comes back only when that leave is cancelled.
CREATE OR REPLACE FUNCTION erp_leave_entry_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ab RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_LEAVE_WRITTEN_ONCE: the leave ledger is only added to';
    END IF;
    IF NEW."absenceId" IS NOT NULL THEN
        SELECT "employmentId", "absenceKind", "absenceStatus", "workingDays" INTO ab
          FROM "ErpAbsence" WHERE "id" = NEW."absenceId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND OR ab."employmentId" <> NEW."employmentId" OR ab."absenceKind" <> 'PAID_LEAVE'
           OR abs(NEW."days") <> ab."workingDays"
           OR (NEW."entryKind" = 'TAKEN' AND ab."absenceStatus" <> 'APPROVED')
           OR (NEW."entryKind" = 'RETURNED' AND ab."absenceStatus" <> 'CANCELLED') THEN
            RAISE EXCEPTION 'ERP_LEAVE_WRITTEN_ONCE: a leave entry follows its own paid leave';
        END IF;
        IF NEW."entryKind" = 'RETURNED' THEN
            PERFORM 1 FROM "ErpLeaveEntry" WHERE "absenceId" = NEW."absenceId" AND "entryKind" = 'TAKEN';
            IF NOT FOUND THEN
                RAISE EXCEPTION 'ERP_LEAVE_WRITTEN_ONCE: only leave that was taken is given back';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_leave_entry_guard ON "ErpLeaveEntry";
CREATE TRIGGER erp_leave_entry_guard BEFORE INSERT OR UPDATE ON "ErpLeaveEntry"
    FOR EACH ROW EXECUTE FUNCTION erp_leave_entry_guard();

-- ─── The approved month ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_time_month_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    last_revision integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-time-month:' || NEW."tenantId" || ':' || NEW."bookId"));
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_HR_CROSS_TENANT: the book is not in this workspace';
        END IF;
        SELECT COALESCE(max("revision"), 0) INTO last_revision
          FROM "ErpTimeMonthApproval" WHERE "bookId" = NEW."bookId" AND "periodCode" = NEW."periodCode";
        IF NEW."revision" <> last_revision + 1 OR NEW."approvalStatus" <> 'APPROVED' THEN
            RAISE EXCEPTION 'ERP_TIME_MONTH_STEP: a month''s approvals are numbered in order';
        END IF;
        -- Nothing in the month still waits for a decision.
        PERFORM 1 FROM "ErpShift" s JOIN "ErpEmployment" e ON e."id" = s."employmentId"
          WHERE e."bookId" = NEW."bookId" AND s."shiftKind" = 'WORKED' AND s."shiftStatus" = 'RECORDED'
            AND to_char(s."workedOn", 'YYYY-MM') = NEW."periodCode";
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_TIME_MONTH_STEP: worked time in the month is not approved';
        END IF;
        PERFORM 1 FROM "ErpAbsence" ab JOIN "ErpEmployment" e ON e."id" = ab."employmentId"
          WHERE e."bookId" = NEW."bookId" AND ab."absenceStatus" = 'REQUESTED'
            AND to_char(ab."startsOn", 'YYYY-MM') <= NEW."periodCode" AND to_char(ab."endsOn", 'YYYY-MM') >= NEW."periodCode";
        IF FOUND THEN
            RAISE EXCEPTION 'ERP_TIME_MONTH_STEP: leave in the month is not decided';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."approvalStatus" <> 'APPROVED' OR NEW."approvalStatus" <> 'REOPENED' OR NEW."version" <> OLD."version" + 1
       OR (to_jsonb(NEW) - ARRAY['approvalStatus', 'reopenCause', 'reopenedByUserId', 'reopenedAt', 'version'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['approvalStatus', 'reopenCause', 'reopenedByUserId', 'reopenedAt', 'version']) THEN
        RAISE EXCEPTION 'ERP_TIME_MONTH_FIXED: an approved month is only reopened, once';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_time_month_guard ON "ErpTimeMonthApproval";
CREATE TRIGGER erp_time_month_guard BEFORE INSERT OR UPDATE ON "ErpTimeMonthApproval"
    FOR EACH ROW EXECUTE FUNCTION erp_time_month_guard();

CREATE OR REPLACE FUNCTION erp_time_month_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_TIME_MONTH_FIXED: approved hours are never rewritten';
    END IF;
    PERFORM 1 FROM "ErpTimeMonthApproval" m JOIN "ErpEmployment" e ON e."bookId" = m."bookId"
      WHERE m."id" = NEW."approvalId" AND m."tenantId" = NEW."tenantId" AND e."id" = NEW."employmentId"
        AND m."approvalStatus" = 'APPROVED';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_TIME_MONTH_FIXED: a line belongs to an approval in force, of the same employer';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_time_month_line_guard ON "ErpTimeMonthLine";
CREATE TRIGGER erp_time_month_line_guard BEFORE INSERT OR UPDATE ON "ErpTimeMonthLine"
    FOR EACH ROW EXECUTE FUNCTION erp_time_month_line_guard();

-- A period obligation never names the Employment Register: its records are
-- filed per event.
ALTER TABLE "ErpFilingObligation" ADD CONSTRAINT "ErpFilingObligation_not_per_event"
    CHECK ("service" <> 'EMPLOYMENT_REGISTER');

-- ─── The restricted medical key ────────────────────────────────────────────

ALTER TABLE "TenantMembership" DROP CONSTRAINT IF EXISTS "TenantMembership_restricted_access_known";
ALTER TABLE "TenantMembership"
    ADD CONSTRAINT "TenantMembership_restricted_access_known"
    CHECK ("restrictedAccess" <@ ARRAY['erp.payroll_view', 'erp.bank_view', 'erp.treasury_view', 'erp.medical_view']::TEXT[]);

-- ─── Grants ────────────────────────────────────────────────────────────────

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpEmployment", "ErpEmployeeStatutoryRecord", "ErpEmploymentContractVersion",
            "ErpEmploymentEvent", "ErpEmploymentSubmission", "ErpShift", "ErpAbsence", "ErpTimeMonthApproval" TO app_user;
        REVOKE DELETE ON "ErpEmployment", "ErpEmployeeStatutoryRecord", "ErpEmploymentContractVersion",
            "ErpEmploymentEvent", "ErpEmploymentSubmission", "ErpShift", "ErpAbsence", "ErpTimeMonthApproval" FROM app_user;
        GRANT SELECT, INSERT ON "ErpLeaveEntry", "ErpTimeMonthLine" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpLeaveEntry", "ErpTimeMonthLine" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────

DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpEmployment', 'ErpEmployeeStatutoryRecord', 'ErpEmploymentContractVersion',
                             'ErpEmploymentEvent', 'ErpEmploymentSubmission', 'ErpShift', 'ErpAbsence',
                             'ErpLeaveEntry', 'ErpTimeMonthApproval', 'ErpTimeMonthLine']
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
