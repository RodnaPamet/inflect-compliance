-- Inflect Business P24: payroll declarations. НАП's declarations 1 and 6 as a
-- person files them, every attempt to file one, and what came back.
--
-- Ten new tables, all empty, all retained by the tenant purge (U21), with
-- foreign keys only to Tenant, ErpBook, ErpEmployment and each other. No
-- existing table, type or constraint changes.
--
-- The guards read the evidence themselves: content is written once, while a
-- declaration is a draft; it is approved by somebody who neither prepared nor
-- submitted it, with no blocker left; an attempt moves only by a step already
-- in its history; and an accepted record keeps its first reference.
--
-- FORWARD-ONLY. Rolling the application back leaves the tables unread.

-- ─── Tables, indexes, references ───────────────────────────────────────────

-- CreateTable
CREATE TABLE "ErpInsuredPersonDetail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "detailKind" TEXT NOT NULL,
    "insuredDetails" TEXT NOT NULL,
    "detailHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpInsuredPersonDetail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationEmployerDetail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "activityRow" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpDeclarationEmployerDetail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclaration" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "declarationKind" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "declarationStatus" TEXT NOT NULL,
    "settledOutcome" TEXT,
    "settledAt" TIMESTAMP(3),
    "dueOn" DATE NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "rulesCode" TEXT NOT NULL,
    "rulesHash" TEXT NOT NULL,
    "sourceRunIds" TEXT[],
    "peopleCount" INTEGER NOT NULL,
    "recordCount" INTEGER NOT NULL,
    "columnCount" INTEGER NOT NULL,
    "findingsJson" JSONB NOT NULL,
    "blockerCount" INTEGER NOT NULL,
    "warningCodes" TEXT[],
    "acceptedWarnings" TEXT[],
    "increaseBasis" TEXT,
    "permissionReference" TEXT,
    "preparedByUserId" TEXT NOT NULL,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "discardCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "declarationId" TEXT NOT NULL,
    "employmentId" TEXT NOT NULL,
    "recordPosition" INTEGER NOT NULL,
    "recordCode" TEXT NOT NULL,
    "recordPayload" TEXT NOT NULL,
    "recordHash" TEXT NOT NULL,
    "recordKeyHash" TEXT NOT NULL,
    "recordResult" TEXT NOT NULL DEFAULT 'PENDING',
    "resultCodes" TEXT[],
    "acceptedReference" TEXT,
    "resultAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationColumn" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "declarationId" TEXT NOT NULL,
    "columnPosition" INTEGER NOT NULL,
    "columnCode" TEXT NOT NULL,
    "paymentCode" TEXT NOT NULL,
    "columnMonth" TEXT NOT NULL,
    "columnDay" DATE NOT NULL,
    "columnPayload" TEXT NOT NULL,
    "columnHash" TEXT NOT NULL,
    "columnResult" TEXT NOT NULL DEFAULT 'PENDING',
    "resultCodes" TEXT[],
    "acceptedReference" TEXT,
    "resultAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationColumn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationLiability" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "declarationId" TEXT NOT NULL,
    "liability" "ErpPayrollLiability" NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "dueOn" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationLiability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationDispute" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "declarationKind" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "openCode" TEXT NOT NULL,
    "openedByUserId" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closeCode" TEXT,
    "disputeNote" TEXT,
    "closedByUserId" TEXT,
    "closedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ErpDeclarationDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "attemptService" TEXT NOT NULL,
    "declarationId" TEXT,
    "certificateId" TEXT,
    "attemptNo" INTEGER NOT NULL,
    "attemptStatus" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "adapterCode" TEXT NOT NULL,
    "attemptChannel" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "authorityId" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMP(3),
    "dispatchedByUserId" TEXT,
    "incomingNumber" TEXT,
    "receivedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "refileDueDay" DATE,
    "replacesAttemptId" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationAttemptEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "attemptVersion" INTEGER NOT NULL,
    "eventKind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "acquisition" TEXT NOT NULL,
    "incomingNumber" TEXT,
    "signedSha256" TEXT,
    "noticeSha256" TEXT,
    "outcomeCodes" TEXT[],
    "ownerUserId" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationAttemptEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpDeclarationProtocol" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "protocolSha256" TEXT NOT NULL,
    "protocolMediaType" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "protocolBase64" TEXT NOT NULL,
    "recordedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpDeclarationProtocol_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpInsuredPersonDetail_tenantId_employmentId_idx" ON "ErpInsuredPersonDetail"("tenantId", "employmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpInsuredPersonDetail_employmentId_detailKind_key" ON "ErpInsuredPersonDetail"("employmentId", "detailKind");

-- CreateIndex
CREATE INDEX "ErpDeclarationEmployerDetail_tenantId_idx" ON "ErpDeclarationEmployerDetail"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationEmployerDetail_bookId_key" ON "ErpDeclarationEmployerDetail"("bookId");

-- CreateIndex
CREATE INDEX "ErpDeclaration_tenantId_bookId_periodLabel_idx" ON "ErpDeclaration"("tenantId", "bookId", "periodLabel");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclaration_tenantId_commandId_key" ON "ErpDeclaration"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclaration_bookId_declarationKind_periodLabel_sequence_key" ON "ErpDeclaration"("bookId", "declarationKind", "periodLabel", "sequence");

-- CreateIndex
CREATE INDEX "ErpDeclarationRecord_tenantId_employmentId_idx" ON "ErpDeclarationRecord"("tenantId", "employmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationRecord_declarationId_recordPosition_key" ON "ErpDeclarationRecord"("declarationId", "recordPosition");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationRecord_declarationId_employmentId_recordCode_key" ON "ErpDeclarationRecord"("declarationId", "employmentId", "recordCode");

-- CreateIndex
CREATE INDEX "ErpDeclarationColumn_tenantId_declarationId_idx" ON "ErpDeclarationColumn"("tenantId", "declarationId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationColumn_declarationId_columnPosition_key" ON "ErpDeclarationColumn"("declarationId", "columnPosition");

-- CreateIndex
CREATE INDEX "ErpDeclarationLiability_tenantId_idx" ON "ErpDeclarationLiability"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationLiability_declarationId_liability_key" ON "ErpDeclarationLiability"("declarationId", "liability");

-- CreateIndex
CREATE INDEX "ErpDeclarationDispute_tenantId_bookId_periodLabel_idx" ON "ErpDeclarationDispute"("tenantId", "bookId", "periodLabel");

-- CreateIndex
CREATE INDEX "ErpDeclarationAttempt_tenantId_bookId_attemptStatus_idx" ON "ErpDeclarationAttempt"("tenantId", "bookId", "attemptStatus");

-- CreateIndex
CREATE INDEX "ErpDeclarationAttempt_tenantId_authorityId_idx" ON "ErpDeclarationAttempt"("tenantId", "authorityId");

-- CreateIndex
CREATE INDEX "ErpDeclarationAttempt_tenantId_incomingNumber_idx" ON "ErpDeclarationAttempt"("tenantId", "incomingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationAttempt_tenantId_commandId_key" ON "ErpDeclarationAttempt"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationAttempt_declarationId_attemptService_attemptN_key" ON "ErpDeclarationAttempt"("declarationId", "attemptService", "attemptNo");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationAttempt_certificateId_attemptService_attemptN_key" ON "ErpDeclarationAttempt"("certificateId", "attemptService", "attemptNo");

-- CreateIndex
CREATE INDEX "ErpDeclarationAttemptEvent_tenantId_attemptId_idx" ON "ErpDeclarationAttemptEvent"("tenantId", "attemptId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationAttemptEvent_tenantId_commandId_key" ON "ErpDeclarationAttemptEvent"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationAttemptEvent_attemptId_attemptVersion_key" ON "ErpDeclarationAttemptEvent"("attemptId", "attemptVersion");

-- CreateIndex
CREATE INDEX "ErpDeclarationProtocol_tenantId_attemptId_idx" ON "ErpDeclarationProtocol"("tenantId", "attemptId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpDeclarationProtocol_attemptId_protocolSha256_key" ON "ErpDeclarationProtocol"("attemptId", "protocolSha256");

-- AddForeignKey
ALTER TABLE "ErpInsuredPersonDetail" ADD CONSTRAINT "ErpInsuredPersonDetail_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpInsuredPersonDetail" ADD CONSTRAINT "ErpInsuredPersonDetail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationEmployerDetail" ADD CONSTRAINT "ErpDeclarationEmployerDetail_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationEmployerDetail" ADD CONSTRAINT "ErpDeclarationEmployerDetail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclaration" ADD CONSTRAINT "ErpDeclaration_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclaration" ADD CONSTRAINT "ErpDeclaration_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationRecord" ADD CONSTRAINT "ErpDeclarationRecord_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "ErpDeclaration"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationRecord" ADD CONSTRAINT "ErpDeclarationRecord_employmentId_fkey" FOREIGN KEY ("employmentId") REFERENCES "ErpEmployment"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationRecord" ADD CONSTRAINT "ErpDeclarationRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationColumn" ADD CONSTRAINT "ErpDeclarationColumn_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "ErpDeclaration"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationColumn" ADD CONSTRAINT "ErpDeclarationColumn_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationLiability" ADD CONSTRAINT "ErpDeclarationLiability_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "ErpDeclaration"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationLiability" ADD CONSTRAINT "ErpDeclarationLiability_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationDispute" ADD CONSTRAINT "ErpDeclarationDispute_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationDispute" ADD CONSTRAINT "ErpDeclarationDispute_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttempt" ADD CONSTRAINT "ErpDeclarationAttempt_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "ErpBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttempt" ADD CONSTRAINT "ErpDeclarationAttempt_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "ErpDeclaration"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttempt" ADD CONSTRAINT "ErpDeclarationAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttemptEvent" ADD CONSTRAINT "ErpDeclarationAttemptEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ErpDeclarationAttempt"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationAttemptEvent" ADD CONSTRAINT "ErpDeclarationAttemptEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpDeclarationProtocol" ADD CONSTRAINT "ErpDeclarationProtocol_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ErpDeclarationAttempt"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ErpDeclarationProtocol" ADD CONSTRAINT "ErpDeclarationProtocol_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── One at a time ─────────────────────────────────────────────────────────
CREATE UNIQUE INDEX "ErpDeclaration_one_unsettled" ON "ErpDeclaration" ("tenantId", "bookId", "declarationKind", "periodLabel")
    WHERE "declarationStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED') AND "settledOutcome" IS NULL;
CREATE UNIQUE INDEX "ErpDeclarationDispute_one_open" ON "ErpDeclarationDispute" ("tenantId", "bookId", "declarationKind", "periodLabel")
    WHERE "closedAt" IS NULL;
CREATE UNIQUE INDEX "ErpDeclarationAttempt_one_number" ON "ErpDeclarationAttempt" ("tenantId", "attemptService", "incomingNumber")
    WHERE "incomingNumber" IS NOT NULL;

-- ─── What a row may say ────────────────────────────────────────────────────
ALTER TABLE "ErpInsuredPersonDetail"
    ADD CONSTRAINT "ErpInsuredPersonDetail_kind" CHECK ("detailKind" IN ('DECLARATION', 'BENEFIT') AND "version" >= 1);
ALTER TABLE "ErpDeclarationEmployerDetail"
    ADD CONSTRAINT "ErpDeclarationEmployerDetail_shape" CHECK ("activityRow" ~ '^[0-9]{1,3}$' AND "version" >= 1);
ALTER TABLE "ErpDeclaration"
    ADD CONSTRAINT "ErpDeclaration_words" CHECK (
        "declarationKind" IN ('CONTRIBUTIONS', 'TAX')
        AND "periodLabel" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'
        AND "declarationStatus" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'DISCARDED')
        AND ("settledOutcome" IS NULL OR "settledOutcome" IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED'))
        AND ("increaseBasis" IS NULL OR "increaseBasis" IN ('PAY_FOR_MONTH', 'ADDITIONAL_INCOME'))
        AND ("discardCode" IS NULL OR "discardCode" IN ('PREPARED_IN_ERROR', 'SOURCE_CHANGED', 'RESULT_REFUSED', 'NOT_SUBMITTED'))),
    ADD CONSTRAINT "ErpDeclaration_counts" CHECK (
        "sequence" >= 1 AND "version" >= 1 AND "peopleCount" >= 0 AND "recordCount" >= 0 AND "columnCount" BETWEEN 0 AND 4 AND "blockerCount" >= 0
        AND "recordCount" + "columnCount" + "blockerCount" > 0
        AND ("declarationKind" <> 'TAX' OR "recordCount" = 0)),
    ADD CONSTRAINT "ErpDeclaration_steps" CHECK (
        ("submittedAt" IS NULL) = ("submittedByUserId" IS NULL)
        AND ("decidedAt" IS NULL) = ("decidedByUserId" IS NULL)
        AND ("declarationStatus" = 'DRAFT') = ("submittedAt" IS NULL AND "decidedAt" IS NULL)
        AND ("declarationStatus" IN ('APPROVED', 'DISCARDED')) = ("decidedAt" IS NOT NULL)
        AND ("declarationStatus" = 'DISCARDED') = ("discardCode" IS NOT NULL)
        AND ("settledAt" IS NULL) = ("settledOutcome" IS NULL)
        AND ("settledOutcome" IS NULL OR "declarationStatus" = 'APPROVED')),
    ADD CONSTRAINT "ErpDeclaration_approval" CHECK (
        "declarationStatus" <> 'APPROVED'
        OR ("submittedByUserId" IS NOT NULL AND "decidedByUserId" <> "preparedByUserId" AND "decidedByUserId" <> "submittedByUserId"
            AND "blockerCount" = 0 AND "acceptedWarnings" = "warningCodes"));
ALTER TABLE "ErpDeclarationRecord"
    ADD CONSTRAINT "ErpDeclarationRecord_words" CHECK (
        "recordPosition" >= 1 AND "recordCode" IN ('INITIAL', 'CORRECTION', 'DELETION') AND "recordResult" IN ('PENDING', 'ACCEPTED', 'REJECTED')),
    ADD CONSTRAINT "ErpDeclarationRecord_result" CHECK (
        ("recordResult" = 'PENDING') = ("resultAt" IS NULL)
        AND ("recordResult" = 'ACCEPTED') = ("acceptedReference" IS NOT NULL)
        AND ("recordResult" <> 'REJECTED' OR cardinality("resultCodes") > 0));
ALTER TABLE "ErpDeclarationColumn"
    ADD CONSTRAINT "ErpDeclarationColumn_words" CHECK (
        "columnPosition" BETWEEN 1 AND 4 AND "columnCode" IN ('REGULAR', 'CORRECTION') AND "paymentCode" IN ('5', '6', '8')
        AND "columnMonth" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' AND "columnResult" IN ('PENDING', 'ACCEPTED', 'REJECTED')),
    ADD CONSTRAINT "ErpDeclarationColumn_result" CHECK (
        ("columnResult" = 'PENDING') = ("resultAt" IS NULL)
        AND ("columnResult" = 'ACCEPTED') = ("acceptedReference" IS NOT NULL));
ALTER TABLE "ErpDeclarationLiability"
    ADD CONSTRAINT "ErpDeclarationLiability_shape" CHECK ("amountMinor" >= 0 AND "liability" NOT IN ('NET_PAY', 'NET_DEDUCTIONS'));
ALTER TABLE "ErpDeclarationDispute"
    ADD CONSTRAINT "ErpDeclarationDispute_words" CHECK (
        "declarationKind" IN ('CONTRIBUTIONS', 'TAX') AND "periodLabel" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'
        AND "openCode" IN ('RESULT_REFUSED', 'RESULT_UNCLEAR', 'FIGURES_DIFFER', 'PAID_TWICE')
        AND ("closeCode" IS NULL OR "closeCode" IN ('RECONCILED', 'CORRECTION_NEEDED', 'OPENED_IN_ERROR'))
        AND ("closedAt" IS NULL) = ("closeCode" IS NULL) AND ("closedAt" IS NULL) = ("closedByUserId" IS NULL)
        AND ("closedAt" IS NULL) = ("disputeNote" IS NULL) AND "version" = CASE WHEN "closedAt" IS NULL THEN 1 ELSE 2 END);
ALTER TABLE "ErpDeclarationAttempt"
    ADD CONSTRAINT "ErpDeclarationAttempt_subject" CHECK (
        ("attemptService" IN ('NAP_D1', 'NAP_D6') AND "declarationId" IS NOT NULL AND "certificateId" IS NULL)
        OR ("attemptService" IN ('NOI_ANNEX_9', 'NOI_ANNEX_10') AND "certificateId" IS NOT NULL AND "declarationId" IS NULL)),
    ADD CONSTRAINT "ErpDeclarationAttempt_words" CHECK (
        "attemptNo" >= 1 AND "version" >= 1 AND "attemptChannel" IN ('PORTAL_HANDOFF', 'APPROVED_API')
        AND "attemptStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED', 'ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT')
        AND ("attemptStatus" <> 'PARTLY_ACCEPTED' OR "attemptService" = 'NAP_D1')),
    ADD CONSTRAINT "ErpDeclarationAttempt_steps" CHECK (
        ("dispatchedAt" IS NULL) = ("dispatchedByUserId" IS NULL)
        AND ("receivedAt" IS NULL) = ("incomingNumber" IS NULL)
        AND ("attemptStatus" IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT')) = ("settledAt" IS NOT NULL)
        AND ("attemptStatus" NOT IN ('DISPATCHING', 'UNKNOWN', 'RECEIVED', 'ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED') OR "dispatchedAt" IS NOT NULL)
        AND ("attemptStatus" NOT IN ('RECEIVED', 'ACCEPTED', 'PARTLY_ACCEPTED') OR "incomingNumber" IS NOT NULL)
        AND ("refileDueDay" IS NULL OR "attemptStatus" IN ('REJECTED', 'PARTLY_ACCEPTED')));
ALTER TABLE "ErpDeclarationAttemptEvent"
    ADD CONSTRAINT "ErpDeclarationAttemptEvent_words" CHECK (
        "eventKind" IN ('PREPARED', 'HANDED_OFF', 'SIGNING_REFUSED', 'UNCERTAIN', 'RECEIPT', 'RECEIPT_WITHDRAWN', 'ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT', 'OWNER_CHANGED')
        AND "acquisition" IN ('INFLECT', 'PORTAL', 'EMAIL_NOTICE', 'PAPER')
        AND ("signedSha256" IS NULL OR "signedSha256" ~ '^[0-9a-f]{64}$') AND ("noticeSha256" IS NULL OR "noticeSha256" ~ '^[0-9a-f]{64}$')
        AND ("eventKind" NOT IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'RECEIPT_WITHDRAWN') OR "noticeSha256" IS NOT NULL));
ALTER TABLE "ErpDeclarationProtocol"
    ADD CONSTRAINT "ErpDeclarationProtocol_shape" CHECK (
        "protocolSha256" ~ '^[0-9a-f]{64}$' AND "byteLength" BETWEEN 1 AND 2097152
        AND "protocolMediaType" IN ('application/pdf', 'application/xml', 'text/plain', 'text/html'));

-- ─── Details ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_insured_detail_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- The product's role holds these columns, so only the owning role, which rotates keys, re-wraps them.
        IF current_user <> 'app_user' AND erp_hr_only_rewraps(to_jsonb(OLD) - 'updatedAt', to_jsonb(NEW) - 'updatedAt', ARRAY['insuredDetails']) THEN
            RETURN NEW;
        END IF;
        IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."employmentId" IS DISTINCT FROM OLD."employmentId"
           OR NEW."detailKind" IS DISTINCT FROM OLD."detailKind" OR NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'ERP_DECLARATION_DETAIL_FIXED: a detail belongs to one employment, and a change names the version it read';
        END IF;
        RETURN NEW;
    END IF;
    PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND OR NEW."version" <> 1 THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the employment is not in this workspace';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_insured_detail_guard BEFORE INSERT OR UPDATE ON "ErpInsuredPersonDetail" FOR EACH ROW EXECUTE FUNCTION erp_insured_detail_guard();

-- Whose book a new row names; and, on the employer's detail, one version at a time.
CREATE OR REPLACE FUNCTION erp_declaration_book_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the book is not in this workspace';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW."bookId" IS DISTINCT FROM OLD."bookId" OR NEW."version" <> OLD."version" + 1) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_DETAIL_FIXED: a detail belongs to one book, and a change names the version it read';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_employer_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationEmployerDetail" FOR EACH ROW EXECUTE FUNCTION erp_declaration_book_guard();

-- ─── Declarations ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION erp_declaration_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['declarationStatus', 'submittedByUserId', 'submittedAt', 'decidedByUserId', 'decidedAt', 'discardCode', 'acceptedWarnings',
                           'settledOutcome', 'settledAt', 'version'];
    last_number integer;
    held_records integer;
    held_columns integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the book is not in this workspace';
        END IF;
        PERFORM erp_payroll_lock_book(NEW."tenantId", NEW."bookId");
        SELECT COALESCE(max("sequence"), 0) INTO last_number FROM "ErpDeclaration"
          WHERE "bookId" = NEW."bookId" AND "declarationKind" = NEW."declarationKind" AND "periodLabel" = NEW."periodLabel";
        IF NEW."sequence" <> last_number + 1 OR NEW."declarationStatus" <> 'DRAFT' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: a declaration starts as a draft, and a month''s are numbered in order';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: what a declaration says is never changed';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DECLARATION_VERSION: a declaration moves one version at a time';
    END IF;
    IF NOT ((OLD."declarationStatus" = 'DRAFT' AND NEW."declarationStatus" IN ('PENDING_APPROVAL', 'DISCARDED'))
         OR (OLD."declarationStatus" = 'PENDING_APPROVAL' AND NEW."declarationStatus" IN ('APPROVED', 'DISCARDED'))
         OR (OLD."declarationStatus" = 'APPROVED' AND OLD."settledOutcome" IS NULL AND NEW."declarationStatus" = 'DISCARDED')
         OR (OLD."declarationStatus" = 'APPROVED' AND OLD."settledOutcome" IS NULL AND NEW."declarationStatus" = 'APPROVED' AND NEW."settledOutcome" IS NOT NULL)) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_STEP: a declaration does not move from % to %', OLD."declarationStatus", NEW."declarationStatus";
    END IF;
    IF OLD."submittedAt" IS NOT NULL AND (NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId")
       OR (OLD."declarationStatus" = 'APPROVED' AND NEW."declarationStatus" = 'APPROVED'
           AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"
                OR NEW."acceptedWarnings" IS DISTINCT FROM OLD."acceptedWarnings")) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a recorded step is never rewritten';
    END IF;
    IF NEW."declarationStatus" = 'PENDING_APPROVAL' THEN
        SELECT count(*) INTO held_records FROM "ErpDeclarationRecord" WHERE "declarationId" = NEW."id";
        SELECT count(*) INTO held_columns FROM "ErpDeclarationColumn" WHERE "declarationId" = NEW."id";
        IF held_records <> NEW."recordCount" OR held_columns <> NEW."columnCount" OR held_records + held_columns = 0 THEN
            RAISE EXCEPTION 'ERP_DECLARATION_INCOMPLETE: the declaration does not hold what it counts';
        END IF;
    END IF;
    IF OLD."declarationStatus" = 'APPROVED' AND NEW."declarationStatus" = 'DISCARDED' AND EXISTS (
        SELECT 1 FROM "ErpDeclarationAttempt" WHERE "declarationId" = NEW."id" AND "attemptStatus" <> 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_DECLARATION_ATTEMPT_OPEN: an attempt to file this was made';
    END IF;
    IF NEW."settledOutcome" IS NOT NULL AND (
        EXISTS (SELECT 1 FROM "ErpDeclarationAttempt" WHERE "declarationId" = NEW."id" AND "attemptStatus" IN ('READY', 'DISPATCHING', 'UNKNOWN', 'RECEIVED'))
        OR (NEW."recordCount" > 0 AND NOT EXISTS (SELECT 1 FROM "ErpDeclarationAttempt" WHERE "declarationId" = NEW."id" AND "attemptService" = 'NAP_D1' AND "attemptStatus" IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED')))
        OR (NEW."columnCount" > 0 AND NOT EXISTS (SELECT 1 FROM "ErpDeclarationAttempt" WHERE "declarationId" = NEW."id" AND "attemptService" = 'NAP_D6' AND "attemptStatus" IN ('ACCEPTED', 'REJECTED')))
        OR (NEW."settledOutcome" = 'ACCEPTED' AND EXISTS (SELECT 1 FROM "ErpDeclarationAttempt" WHERE "declarationId" = NEW."id" AND "attemptStatus" IN ('PARTLY_ACCEPTED', 'REJECTED')))) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_NOT_DECIDED: the authority has not decided everything this declaration files';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_guard BEFORE INSERT OR UPDATE ON "ErpDeclaration" FOR EACH ROW EXECUTE FUNCTION erp_declaration_guard();

-- Records and columns join a draft. Afterwards only the authority's result is
-- written, once, and only after the attempt that brought it is settled.
CREATE OR REPLACE FUNCTION erp_declaration_record_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['recordResult', 'resultCodes', 'acceptedReference', 'resultAt'];
    d record;
    a record;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "bookId", "declarationStatus", "declarationKind" INTO d FROM "ErpDeclaration" WHERE "id" = NEW."declarationId" AND "tenantId" = NEW."tenantId" FOR SHARE;
        IF NOT FOUND OR d."declarationStatus" <> 'DRAFT' OR d."declarationKind" <> 'CONTRIBUTIONS' OR NEW."recordResult" <> 'PENDING' THEN
            RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a record joins only a draft';
        END IF;
        PERFORM 1 FROM "ErpEmployment" WHERE "id" = NEW."employmentId" AND "tenantId" = NEW."tenantId" AND "bookId" = d."bookId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the employment is not with this employer';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['recordPayload']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR OLD."recordResult" <> 'PENDING' OR NEW."recordResult" = 'PENDING' THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a record is written once, and its result once';
    END IF;
    SELECT "attemptStatus", "incomingNumber" INTO a FROM "ErpDeclarationAttempt"
      WHERE "declarationId" = NEW."declarationId" AND "attemptService" = 'NAP_D1' ORDER BY "attemptNo" DESC LIMIT 1;
    IF NOT FOUND OR a."attemptStatus" NOT IN ('ACCEPTED', 'PARTLY_ACCEPTED')
       OR (a."attemptStatus" = 'ACCEPTED' AND NEW."recordResult" <> 'ACCEPTED')
       OR (NEW."recordResult" = 'ACCEPTED' AND NEW."acceptedReference" IS DISTINCT FROM a."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_DECLARATION_NOT_DECIDED: a record''s result comes from the decision on its file';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_record_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationRecord" FOR EACH ROW EXECUTE FUNCTION erp_declaration_record_guard();

CREATE OR REPLACE FUNCTION erp_declaration_column_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['columnResult', 'resultCodes', 'acceptedReference', 'resultAt'];
    d record;
    a record;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "declarationStatus", "declarationKind", "periodLabel" INTO d FROM "ErpDeclaration" WHERE "id" = NEW."declarationId" AND "tenantId" = NEW."tenantId" FOR SHARE;
        IF NOT FOUND OR d."declarationStatus" <> 'DRAFT' OR NEW."columnResult" <> 'PENDING' OR NEW."columnMonth" <> d."periodLabel"
           OR (d."declarationKind" = 'TAX') <> (NEW."paymentCode" = '8') THEN
            RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a column joins only a draft, for its own month and kind';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['columnPayload']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR OLD."columnResult" <> 'PENDING' OR NEW."columnResult" = 'PENDING' THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a column is written once, and its result once';
    END IF;
    SELECT "attemptStatus", "incomingNumber" INTO a FROM "ErpDeclarationAttempt"
      WHERE "declarationId" = NEW."declarationId" AND "attemptService" = 'NAP_D6' ORDER BY "attemptNo" DESC LIMIT 1;
    IF NOT FOUND OR a."attemptStatus" IS DISTINCT FROM NEW."columnResult"
       OR (NEW."columnResult" = 'ACCEPTED' AND NEW."acceptedReference" IS DISTINCT FROM a."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_DECLARATION_NOT_DECIDED: a column''s result comes from the decision on its file';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_column_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationColumn" FOR EACH ROW EXECUTE FUNCTION erp_declaration_column_guard();

CREATE OR REPLACE FUNCTION erp_declaration_liability_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: what a declaration owes is written once';
    END IF;
    PERFORM 1 FROM "ErpDeclaration" WHERE "id" = NEW."declarationId" AND "tenantId" = NEW."tenantId" AND "declarationStatus" = 'APPROVED'
        AND "settledOutcome" IS NULL AND ("declarationKind" = 'TAX') = (NEW."liability" = 'INCOME_TAX') FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_DECLARATION_NOT_APPROVED: only an approved declaration says what is owed';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_liability_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationLiability" FOR EACH ROW EXECUTE FUNCTION erp_declaration_liability_guard();

CREATE OR REPLACE FUNCTION erp_declaration_dispute_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['closeCode', 'disputeNote', 'closedByUserId', 'closedAt', 'version'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM "ErpBook" WHERE "id" = NEW."bookId" AND "tenantId" = NEW."tenantId";
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the book is not in this workspace';
        END IF;
        IF NEW."closedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: a doubt starts open';
        END IF;
        RETURN NEW;
    END IF;
    -- The product's role holds these columns, so only the owning role, which rotates keys, re-wraps them.
    IF current_user <> 'app_user' AND erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['disputeNote']) THEN
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR OLD."closedAt" IS NOT NULL OR NEW."closedAt" IS NULL THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a doubt is closed once';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_dispute_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationDispute" FOR EACH ROW EXECUTE FUNCTION erp_declaration_dispute_guard();

-- ─── Attempts ──────────────────────────────────────────────────────────────
-- A step is written to the history first; the attempt then moves to what it says.
CREATE OR REPLACE FUNCTION erp_declaration_attempt_event_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    t record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a step is written once';
    END IF;
    SELECT "tenantId", "attemptStatus", "version" INTO t FROM "ErpDeclarationAttempt" WHERE "id" = NEW."attemptId" FOR UPDATE;
    IF NOT FOUND OR t."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: the attempt is not in this workspace';
    END IF;
    IF NEW."eventKind" = 'PREPARED' THEN
        IF t."version" <> 1 OR NEW."attemptVersion" <> 1 OR t."attemptStatus" <> 'READY' OR NEW."toStatus" <> 'READY' THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: an attempt is prepared once';
        END IF;
    ELSIF NEW."attemptVersion" <> t."version" + 1 OR NEW."fromStatus" IS DISTINCT FROM t."attemptStatus" THEN
        RAISE EXCEPTION 'ERP_DECLARATION_VERSION: this step does not follow where the attempt stands';
    END IF;
    IF NEW."eventKind" = 'SIGNING_REFUSED' AND EXISTS (
        SELECT 1 FROM "ErpDeclarationAttemptEvent" h WHERE h."attemptId" = NEW."attemptId" AND h."eventKind" = 'HANDED_OFF' AND h."signedSha256" IS NOT NULL) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_SIGNED_FILE_RECORDED: the handoff names a signed file';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_attempt_event_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationAttemptEvent" FOR EACH ROW EXECUTE FUNCTION erp_declaration_attempt_event_guard();

-- Whether a period's filing is in doubt, and so files and pays nothing more.
CREATE OR REPLACE FUNCTION erp_declaration_disputed(tenant text, book text, kind text, label text) RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM "ErpDeclarationDispute" x
      WHERE x."tenantId" = tenant AND x."bookId" = book AND x."declarationKind" = kind AND x."periodLabel" = label AND x."closedAt" IS NULL);
$$;

CREATE OR REPLACE FUNCTION erp_declaration_attempt_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    moving text[] := ARRAY['attemptStatus', 'ownerUserId', 'dispatchedAt', 'dispatchedByUserId', 'incomingNumber', 'receivedAt', 'settledAt', 'refileDueDay', 'version'];
    d record;
    e record;
BEGIN
    IF NEW."declarationId" IS NOT NULL THEN
        SELECT "tenantId", "bookId", "declarationKind", "periodLabel", "declarationStatus", "settledOutcome", "contentHash", "recordCount", "columnCount"
          INTO d FROM "ErpDeclaration" WHERE "id" = NEW."declarationId";
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."attemptStatus" <> 'READY' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_DECLARATION_STEP: an attempt starts ready';
        END IF;
        IF NEW."declarationId" IS NOT NULL THEN
            IF d."tenantId" IS DISTINCT FROM NEW."tenantId" OR d."bookId" IS DISTINCT FROM NEW."bookId" OR d."declarationStatus" IS DISTINCT FROM 'APPROVED'
               OR d."settledOutcome" IS NOT NULL OR d."contentHash" IS DISTINCT FROM NEW."contentHash"
               OR (NEW."attemptService" = 'NAP_D1' AND d."recordCount" = 0) OR (NEW."attemptService" = 'NAP_D6' AND d."columnCount" = 0) THEN
                RAISE EXCEPTION 'ERP_DECLARATION_NOT_APPROVED: an attempt files an approved declaration that is not settled';
            END IF;
            IF erp_declaration_disputed(d."tenantId", d."bookId", d."declarationKind", d."periodLabel") THEN
                RAISE EXCEPTION 'ERP_DECLARATION_DISPUTED: this month''s filing is in doubt';
            END IF;
            IF NEW."attemptNo" > 1 AND NOT EXISTS (
                SELECT 1 FROM "ErpDeclarationAttempt" o WHERE o."id" = NEW."replacesAttemptId" AND o."declarationId" = NEW."declarationId"
                   AND o."attemptService" = NEW."attemptService" AND o."attemptNo" = NEW."attemptNo" - 1 AND o."attemptStatus" = 'NOT_SENT') THEN
                RAISE EXCEPTION 'ERP_DECLARATION_ATTEMPT_OPEN: only what was never sent is tried again';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: what an attempt files never changes, and versions move by one';
    END IF;
    IF OLD."attemptStatus" IN ('ACCEPTED', 'PARTLY_ACCEPTED', 'REJECTED', 'NOT_SENT') THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a settled attempt is final';
    END IF;
    SELECT "eventKind", "fromStatus", "toStatus", "incomingNumber", "ownerUserId" INTO e FROM "ErpDeclarationAttemptEvent"
     WHERE "attemptId" = NEW."id" AND "attemptVersion" = NEW."version";
    IF NOT FOUND OR e."fromStatus" IS DISTINCT FROM OLD."attemptStatus" OR e."toStatus" IS DISTINCT FROM NEW."attemptStatus"
       OR e."ownerUserId" IS DISTINCT FROM NEW."ownerUserId"
       OR (NEW."attemptStatus" = 'RECEIVED' AND e."incomingNumber" IS DISTINCT FROM NEW."incomingNumber" AND e."eventKind" = 'RECEIPT') THEN
        RAISE EXCEPTION 'ERP_DECLARATION_STEP: a step is written to the history first';
    END IF;
    IF OLD."dispatchedAt" IS NOT NULL AND (NEW."dispatchedAt" IS DISTINCT FROM OLD."dispatchedAt" OR NEW."dispatchedByUserId" IS DISTINCT FROM OLD."dispatchedByUserId")
       OR OLD."receivedAt" IS NOT NULL AND (NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt" OR NEW."incomingNumber" IS DISTINCT FROM OLD."incomingNumber")
          AND NOT (e."eventKind" = 'RECEIPT_WITHDRAWN' AND NEW."receivedAt" IS NULL AND NEW."incomingNumber" IS NULL AND e."incomingNumber" IS NOT DISTINCT FROM OLD."incomingNumber") THEN
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a recorded step is never rewritten';
    END IF;
    -- Nested, because `d` is read only where it was filled.
    IF NEW."declarationId" IS NOT NULL THEN
        IF NEW."attemptStatus" = 'DISPATCHING' AND OLD."attemptStatus" = 'READY'
           AND erp_declaration_disputed(d."tenantId", d."bookId", d."declarationKind", d."periodLabel") THEN
            RAISE EXCEPTION 'ERP_DECLARATION_DISPUTED: this month''s filing is in doubt';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_attempt_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationAttempt" FOR EACH ROW EXECUTE FUNCTION erp_declaration_attempt_guard();

CREATE OR REPLACE FUNCTION erp_declaration_protocol_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF erp_hr_only_rewraps(to_jsonb(OLD), to_jsonb(NEW), ARRAY['protocolBase64']) THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'ERP_DECLARATION_FIXED: a protocol is kept as it came';
    END IF;
    PERFORM 1 FROM "ErpDeclarationAttempt" WHERE "id" = NEW."attemptId" AND "tenantId" = NEW."tenantId" AND "dispatchedAt" IS NOT NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ERP_DECLARATION_CROSS_TENANT: a protocol answers an attempt that was handed off here';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_declaration_protocol_guard BEFORE INSERT OR UPDATE ON "ErpDeclarationProtocol" FOR EACH ROW EXECUTE FUNCTION erp_declaration_protocol_guard();

-- ─── Grants ────────────────────────────────────────────────────────────────
-- The rotation sweeps re-wrap as the owning role, so the product role may
-- update only the columns a step moves.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT ON "ErpInsuredPersonDetail", "ErpDeclarationEmployerDetail", "ErpDeclaration", "ErpDeclarationRecord", "ErpDeclarationColumn", "ErpDeclarationLiability", "ErpDeclarationDispute", "ErpDeclarationAttempt", "ErpDeclarationAttemptEvent", "ErpDeclarationProtocol" TO app_user;
        REVOKE UPDATE, DELETE ON "ErpInsuredPersonDetail", "ErpDeclarationEmployerDetail", "ErpDeclaration", "ErpDeclarationRecord", "ErpDeclarationColumn", "ErpDeclarationLiability", "ErpDeclarationDispute", "ErpDeclarationAttempt", "ErpDeclarationAttemptEvent", "ErpDeclarationProtocol" FROM app_user;
        GRANT UPDATE ("insuredDetails", "detailHash", "version", "updatedByUserId", "updatedAt") ON "ErpInsuredPersonDetail" TO app_user;
        GRANT UPDATE ("activityRow", "version", "updatedByUserId", "updatedAt") ON "ErpDeclarationEmployerDetail" TO app_user;
        GRANT UPDATE ("declarationStatus", "submittedByUserId", "submittedAt", "decidedByUserId", "decidedAt", "discardCode", "acceptedWarnings",
            "settledOutcome", "settledAt", "version") ON "ErpDeclaration" TO app_user;
        GRANT UPDATE ("recordResult", "resultCodes", "acceptedReference", "resultAt") ON "ErpDeclarationRecord" TO app_user;
        GRANT UPDATE ("columnResult", "resultCodes", "acceptedReference", "resultAt") ON "ErpDeclarationColumn" TO app_user;
        GRANT UPDATE ("closeCode", "disputeNote", "closedByUserId", "closedAt", "version") ON "ErpDeclarationDispute" TO app_user;
        GRANT UPDATE ("attemptStatus", "ownerUserId", "dispatchedAt", "dispatchedByUserId", "incomingNumber", "receivedAt", "settledAt", "refileDueDay", "version")
            ON "ErpDeclarationAttempt" TO app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpInsuredPersonDetail', 'ErpDeclarationEmployerDetail', 'ErpDeclaration', 'ErpDeclarationRecord', 'ErpDeclarationColumn', 'ErpDeclarationLiability', 'ErpDeclarationDispute', 'ErpDeclarationAttempt', 'ErpDeclarationAttemptEvent', 'ErpDeclarationProtocol']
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
