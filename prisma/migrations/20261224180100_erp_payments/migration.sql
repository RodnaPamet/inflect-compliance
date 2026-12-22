-- Inflect Business P21: payments and cash. The accounts Inflect may pay, the
-- limits on each bank account, tax and salary amounts that may be paid,
-- payment batches with their instructions, approvals, one dispatch and the
-- bank's notices; and cash boxes with their vouchers and counts.
--
-- Additive: new tables only. FORWARD-ONLY: a rollback of the application
-- leaves them unused.

-- CreateTable
CREATE TABLE "ErpPayee" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "payeeKind" TEXT NOT NULL,
    "supplierId" TEXT,
    "payeeLegalName" TEXT NOT NULL,
    "payeeAccountNumber" TEXT NOT NULL,
    "payeeAccountHash" TEXT NOT NULL,
    "payeeAccountTail" TEXT NOT NULL,
    "payeeBic" TEXT NOT NULL,
    "payeeStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "verifyMethod" TEXT,
    "verifyEvidenceRef" TEXT,
    "payeeRejectCode" TEXT,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "retireCode" TEXT,
    "retiredByUserId" TEXT,
    "retiredAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPayee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentLimit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "limitRevision" INTEGER NOT NULL,
    "debtorBic" TEXT NOT NULL,
    "instructionMaxMinor" INTEGER NOT NULL,
    "batchMaxMinor" INTEGER NOT NULL,
    "dayMaxMinor" INTEGER NOT NULL,
    "secondApproverFromMinor" INTEGER,
    "approvalDays" INTEGER NOT NULL,
    "limitStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposedByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentLimit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentObligation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "obligationKind" TEXT NOT NULL,
    "obligationSource" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceRevision" INTEGER NOT NULL DEFAULT 1,
    "obligationLabel" TEXT NOT NULL,
    "payeeId" TEXT NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "dueDay" DATE NOT NULL,
    "filingId" TEXT,
    "obligationStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "createdByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentObligation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "batchNumber" INTEGER NOT NULL,
    "batchKind" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "executionDay" DATE NOT NULL,
    "batchStatus" TEXT NOT NULL DEFAULT 'PREPARED',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "contentHash" TEXT,
    "totalMinor" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "preparedByUserIds" TEXT[],
    "createdByUserId" TEXT NOT NULL,
    "limitId" TEXT,
    "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
    "submittedByUserId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvalExpiresAt" TIMESTAMP(3),
    "releasedByUserId" TEXT,
    "releasedAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelCode" TEXT,
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentInstruction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "itemKind" TEXT NOT NULL,
    "openItemId" TEXT,
    "obligationId" TEXT,
    "payeeId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "endToEndRef" TEXT NOT NULL,
    "remittanceText" TEXT NOT NULL,
    "lineState" TEXT NOT NULL DEFAULT 'PREPARED',
    "stateCode" TEXT,
    "providerLineRef" TEXT,
    "lastNoticeAt" TIMESTAMP(3),
    "holdOwnerUserId" TEXT,
    "settledMatchId" TEXT,
    "settledAt" TIMESTAMP(3),
    "retryOfInstructionId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentInstruction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentApproval" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "decision" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "approvalSeal" TEXT NOT NULL,
    "approverUserId" TEXT NOT NULL,
    "returnCode" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentDispatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "provider" TEXT,
    "fileFormat" TEXT,
    "environment" TEXT NOT NULL DEFAULT 'TEST',
    "messageRef" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "fileSha256" TEXT,
    "dispatchState" TEXT NOT NULL DEFAULT 'SENDING',
    "refusalCode" TEXT,
    "providerBatchRef" TEXT,
    "sentByUserId" TEXT NOT NULL,
    "answeredAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpPaymentNotice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "instructionId" TEXT NOT NULL,
    "noticeSource" TEXT NOT NULL,
    "noticeKey" TEXT NOT NULL,
    "noticeState" TEXT NOT NULL,
    "noticeCode" TEXT,
    "noticeAt" TIMESTAMP(3) NOT NULL,
    "noticeEvidenceRef" TEXT,
    "outcome" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "recordedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpPaymentNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCashBox" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "boxLabel" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "custodianUserId" TEXT NOT NULL,
    "boxStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCashBox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCashVoucher" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "cashBoxId" TEXT NOT NULL,
    "voucherNumber" INTEGER NOT NULL,
    "voucherKind" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "voucherDay" DATE NOT NULL,
    "counterAccountId" TEXT NOT NULL,
    "documentRef" TEXT,
    "fiscalReceiptRef" TEXT,
    "voucherMemo" TEXT NOT NULL,
    "voucherStatus" TEXT NOT NULL DEFAULT 'PROPOSED',
    "voucherRejectCode" TEXT,
    "journalId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCashVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpCashCount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "cashBoxId" TEXT NOT NULL,
    "countDay" DATE NOT NULL,
    "denominationsJson" JSONB NOT NULL,
    "countedMinor" INTEGER NOT NULL,
    "expectedMinor" INTEGER NOT NULL,
    "varianceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "countNote" TEXT,
    "countedByUserId" TEXT NOT NULL,
    "countStatus" TEXT NOT NULL DEFAULT 'COUNTED',
    "varianceCode" TEXT,
    "varianceAccountId" TEXT,
    "journalId" TEXT,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "commandId" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpCashCount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpPayee_tenantId_bookId_payeeStatus_createdAt_idx" ON "ErpPayee"("tenantId", "bookId", "payeeStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ErpPayee_tenantId_supplierId_idx" ON "ErpPayee"("tenantId", "supplierId");

-- CreateIndex
CREATE INDEX "ErpPayee_tenantId_payeeAccountHash_idx" ON "ErpPayee"("tenantId", "payeeAccountHash");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPayee_tenantId_commandId_key" ON "ErpPayee"("tenantId", "commandId");

-- CreateIndex
CREATE INDEX "ErpPaymentLimit_tenantId_bankAccountId_limitStatus_idx" ON "ErpPaymentLimit"("tenantId", "bankAccountId", "limitStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentLimit_tenantId_commandId_key" ON "ErpPaymentLimit"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentLimit_bankAccountId_limitRevision_key" ON "ErpPaymentLimit"("bankAccountId", "limitRevision");

-- CreateIndex
CREATE INDEX "ErpPaymentObligation_tenantId_bookId_obligationStatus_dueDa_idx" ON "ErpPaymentObligation"("tenantId", "bookId", "obligationStatus", "dueDay");

-- CreateIndex
CREATE INDEX "ErpPaymentObligation_tenantId_payeeId_idx" ON "ErpPaymentObligation"("tenantId", "payeeId");

-- CreateIndex
CREATE INDEX "ErpPaymentObligation_tenantId_ledgerAccountId_idx" ON "ErpPaymentObligation"("tenantId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "ErpPaymentObligation_tenantId_filingId_idx" ON "ErpPaymentObligation"("tenantId", "filingId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentObligation_tenantId_commandId_key" ON "ErpPaymentObligation"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentObligation_tenantId_bookId_obligationSource_sourc_key" ON "ErpPaymentObligation"("tenantId", "bookId", "obligationSource", "sourceKey", "sourceRevision");

-- CreateIndex
CREATE INDEX "ErpPaymentBatch_tenantId_bookId_batchStatus_createdAt_idx" ON "ErpPaymentBatch"("tenantId", "bookId", "batchStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ErpPaymentBatch_tenantId_bankAccountId_executionDay_idx" ON "ErpPaymentBatch"("tenantId", "bankAccountId", "executionDay");

-- CreateIndex
CREATE INDEX "ErpPaymentBatch_tenantId_limitId_idx" ON "ErpPaymentBatch"("tenantId", "limitId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentBatch_tenantId_commandId_key" ON "ErpPaymentBatch"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentBatch_bookId_batchNumber_key" ON "ErpPaymentBatch"("bookId", "batchNumber");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_bookId_lineState_idx" ON "ErpPaymentInstruction"("tenantId", "bookId", "lineState");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_openItemId_idx" ON "ErpPaymentInstruction"("tenantId", "openItemId");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_obligationId_idx" ON "ErpPaymentInstruction"("tenantId", "obligationId");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_payeeId_idx" ON "ErpPaymentInstruction"("tenantId", "payeeId");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_settledMatchId_idx" ON "ErpPaymentInstruction"("tenantId", "settledMatchId");

-- CreateIndex
CREATE INDEX "ErpPaymentInstruction_tenantId_retryOfInstructionId_idx" ON "ErpPaymentInstruction"("tenantId", "retryOfInstructionId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentInstruction_tenantId_endToEndRef_key" ON "ErpPaymentInstruction"("tenantId", "endToEndRef");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentInstruction_batchId_position_key" ON "ErpPaymentInstruction"("batchId", "position");

-- CreateIndex
CREATE INDEX "ErpPaymentApproval_tenantId_batchId_idx" ON "ErpPaymentApproval"("tenantId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentApproval_batchId_revision_approverUserId_key" ON "ErpPaymentApproval"("batchId", "revision", "approverUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentDispatch_batchId_key" ON "ErpPaymentDispatch"("batchId");

-- CreateIndex
CREATE INDEX "ErpPaymentDispatch_tenantId_dispatchState_idx" ON "ErpPaymentDispatch"("tenantId", "dispatchState");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentDispatch_tenantId_messageRef_key" ON "ErpPaymentDispatch"("tenantId", "messageRef");

-- CreateIndex
CREATE INDEX "ErpPaymentNotice_tenantId_instructionId_createdAt_idx" ON "ErpPaymentNotice"("tenantId", "instructionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ErpPaymentNotice_tenantId_noticeSource_noticeKey_key" ON "ErpPaymentNotice"("tenantId", "noticeSource", "noticeKey");

-- CreateIndex
CREATE INDEX "ErpCashBox_tenantId_bookId_boxStatus_idx" ON "ErpCashBox"("tenantId", "bookId", "boxStatus");

-- CreateIndex
CREATE INDEX "ErpCashBox_tenantId_ledgerAccountId_idx" ON "ErpCashBox"("tenantId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "ErpCashVoucher_tenantId_bookId_voucherStatus_idx" ON "ErpCashVoucher"("tenantId", "bookId", "voucherStatus");

-- CreateIndex
CREATE INDEX "ErpCashVoucher_tenantId_counterAccountId_idx" ON "ErpCashVoucher"("tenantId", "counterAccountId");

-- CreateIndex
CREATE INDEX "ErpCashVoucher_tenantId_journalId_idx" ON "ErpCashVoucher"("tenantId", "journalId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCashVoucher_tenantId_commandId_key" ON "ErpCashVoucher"("tenantId", "commandId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCashVoucher_cashBoxId_voucherNumber_key" ON "ErpCashVoucher"("cashBoxId", "voucherNumber");

-- CreateIndex
CREATE INDEX "ErpCashCount_tenantId_cashBoxId_createdAt_idx" ON "ErpCashCount"("tenantId", "cashBoxId", "createdAt");

-- CreateIndex
CREATE INDEX "ErpCashCount_tenantId_varianceAccountId_idx" ON "ErpCashCount"("tenantId", "varianceAccountId");

-- CreateIndex
CREATE INDEX "ErpCashCount_tenantId_journalId_idx" ON "ErpCashCount"("tenantId", "journalId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpCashCount_tenantId_commandId_key" ON "ErpCashCount"("tenantId", "commandId");

-- AddForeignKey
ALTER TABLE "ErpPayee" ADD CONSTRAINT "ErpPayee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentLimit" ADD CONSTRAINT "ErpPaymentLimit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentObligation" ADD CONSTRAINT "ErpPaymentObligation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentBatch" ADD CONSTRAINT "ErpPaymentBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentInstruction" ADD CONSTRAINT "ErpPaymentInstruction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentInstruction" ADD CONSTRAINT "ErpPaymentInstruction_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ErpPaymentBatch"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentApproval" ADD CONSTRAINT "ErpPaymentApproval_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentApproval" ADD CONSTRAINT "ErpPaymentApproval_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ErpPaymentBatch"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentDispatch" ADD CONSTRAINT "ErpPaymentDispatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentDispatch" ADD CONSTRAINT "ErpPaymentDispatch_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ErpPaymentBatch"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentNotice" ADD CONSTRAINT "ErpPaymentNotice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpPaymentNotice" ADD CONSTRAINT "ErpPaymentNotice_instructionId_fkey" FOREIGN KEY ("instructionId") REFERENCES "ErpPaymentInstruction"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCashBox" ADD CONSTRAINT "ErpCashBox_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCashVoucher" ADD CONSTRAINT "ErpCashVoucher_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCashVoucher" ADD CONSTRAINT "ErpCashVoucher_cashBoxId_fkey" FOREIGN KEY ("cashBoxId") REFERENCES "ErpCashBox"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCashCount" ADD CONSTRAINT "ErpCashCount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpCashCount" ADD CONSTRAINT "ErpCashCount_cashBoxId_fkey" FOREIGN KEY ("cashBoxId") REFERENCES "ErpCashBox"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Shapes ────────────────────────────────────────────────────────────────
-- A CHECK admits NULL, so a compared column that may be absent is also asked
-- IS NOT NULL.
ALTER TABLE "ErpPayee" ADD CONSTRAINT "ErpPayee_shape"
    CHECK ("payeeKind" IN ('SUPPLIER', 'TAX_AUTHORITY', 'EMPLOYEE', 'OTHER')
       AND (("payeeKind" = 'SUPPLIER') = ("supplierId" IS NOT NULL))
       AND "payeeStatus" IN ('PENDING', 'VERIFIED', 'REJECTED', 'RETIRED')
       AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND ("decidedByUserId" IS NULL OR "decidedByUserId" <> "createdByUserId")
       AND ("payeeStatus" <> 'VERIFIED' OR ("decidedAt" IS NOT NULL AND "verifyMethod" IS NOT NULL AND "verifyEvidenceRef" IS NOT NULL))
       AND (("payeeStatus" = 'REJECTED') = ("payeeRejectCode" IS NOT NULL))
       AND ("payeeStatus" <> 'REJECTED' OR "decidedAt" IS NOT NULL)
       AND (("payeeStatus" = 'RETIRED') = ("retiredAt" IS NOT NULL))
       AND (("retiredAt" IS NULL) = ("retiredByUserId" IS NULL))
       AND (("retiredAt" IS NULL) = ("retireCode" IS NULL))
       AND "version" >= 1);
CREATE UNIQUE INDEX "ErpPayee_live_account_key" ON "ErpPayee"("tenantId", "bookId", "payeeKind", coalesce("supplierId", ''), "payeeAccountHash")
    WHERE "payeeStatus" IN ('PENDING', 'VERIFIED');

ALTER TABLE "ErpPaymentLimit" ADD CONSTRAINT "ErpPaymentLimit_shape"
    CHECK ("limitRevision" >= 1 AND "instructionMaxMinor" >= 1 AND "batchMaxMinor" >= "instructionMaxMinor" AND "dayMaxMinor" >= "batchMaxMinor"
       AND "dayMaxMinor" <= 2000000000
       AND ("secondApproverFromMinor" IS NULL OR "secondApproverFromMinor" >= 1)
       AND "approvalDays" BETWEEN 1 AND 30
       AND "limitStatus" IN ('PROPOSED', 'IN_FORCE', 'SUPERSEDED', 'REJECTED')
       AND (("limitStatus" = 'PROPOSED') = ("decidedAt" IS NULL))
       AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND ("decidedByUserId" IS NULL OR "decidedByUserId" <> "proposedByUserId")
       AND "version" >= 1);
CREATE UNIQUE INDEX "ErpPaymentLimit_in_force_key" ON "ErpPaymentLimit"("bankAccountId") WHERE "limitStatus" = 'IN_FORCE';
CREATE UNIQUE INDEX "ErpPaymentLimit_proposed_key" ON "ErpPaymentLimit"("bankAccountId") WHERE "limitStatus" = 'PROPOSED';

ALTER TABLE "ErpPaymentObligation" ADD CONSTRAINT "ErpPaymentObligation_shape"
    CHECK ("obligationKind" IN ('TAX', 'PAYROLL')
       AND "sourceRevision" >= 1 AND "amountMinor" BETWEEN 1 AND 2000000000
       AND ("filingId" IS NULL OR "obligationKind" = 'TAX')
       AND "obligationStatus" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN')
       AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND ("obligationStatus" NOT IN ('APPROVED', 'REJECTED') OR ("decidedByUserId" IS NOT NULL AND "decidedByUserId" <> "createdByUserId"))
       AND "version" >= 1);
CREATE UNIQUE INDEX "ErpPaymentObligation_live_source_key" ON "ErpPaymentObligation"("tenantId", "bookId", "obligationSource", "sourceKey")
    WHERE "obligationStatus" IN ('PROPOSED', 'APPROVED');

ALTER TABLE "ErpPaymentBatch" ADD CONSTRAINT "ErpPaymentBatch_shape"
    CHECK ("batchNumber" >= 1 AND "batchKind" IN ('SUPPLIER', 'TAX', 'PAYROLL')
       AND "batchStatus" IN ('PREPARED', 'SUBMITTED', 'APPROVED', 'RELEASED', 'CANCELLED')
       AND "revision" >= 1 AND "totalMinor" BETWEEN 0 AND 2000000000 AND "lineCount" BETWEEN 0 AND 200
       AND "requiredApprovals" IN (1, 2) AND cardinality("preparedByUserIds") >= 1
       AND ("batchStatus" NOT IN ('SUBMITTED', 'APPROVED', 'RELEASED')
            OR ("contentHash" IS NOT NULL AND "limitId" IS NOT NULL AND "submittedAt" IS NOT NULL AND "submittedByUserId" IS NOT NULL AND "lineCount" >= 1 AND "totalMinor" >= 1))
       AND ("batchStatus" <> 'PREPARED' OR ("contentHash" IS NULL AND "approvedAt" IS NULL AND "submittedAt" IS NULL))
       AND (("approvedAt" IS NULL) = ("approvalExpiresAt" IS NULL))
       AND ("batchStatus" NOT IN ('APPROVED', 'RELEASED') OR "approvedAt" IS NOT NULL)
       AND (("batchStatus" = 'RELEASED') = ("releasedAt" IS NOT NULL))
       AND (("releasedAt" IS NULL) = ("releasedByUserId" IS NULL))
       AND ("releasedByUserId" IS NULL OR NOT ("releasedByUserId" = ANY ("preparedByUserIds")))
       AND ("releasedAt" IS NULL OR "releasedAt" < "approvalExpiresAt")
       AND (("batchStatus" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
       AND (("cancelledAt" IS NULL) = ("cancelledByUserId" IS NULL))
       AND (("cancelledAt" IS NULL) = ("cancelCode" IS NULL))
       AND "version" >= 1);

ALTER TABLE "ErpPaymentInstruction" ADD CONSTRAINT "ErpPaymentInstruction_shape"
    CHECK ("position" >= 1 AND "amountMinor" BETWEEN 1 AND 2000000000
       AND "itemKind" IN ('OPEN_ITEM', 'OBLIGATION')
       AND (("itemKind" = 'OPEN_ITEM') = ("openItemId" IS NOT NULL))
       AND (("itemKind" = 'OBLIGATION') = ("obligationId" IS NOT NULL))
       AND "endToEndRef" ~ '^[A-Z0-9-]{8,35}$'
       AND "lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'REJECTED', 'SETTLED', 'RETURNED', 'WITHDRAWN')
       AND ("lineState" <> 'REJECTED' OR "stateCode" IS NOT NULL)
       AND ("lineState" <> 'UNKNOWN' OR "holdOwnerUserId" IS NOT NULL)
       AND (("lineState" IN ('SETTLED', 'RETURNED')) = ("settledMatchId" IS NOT NULL))
       AND (("settledMatchId" IS NULL) = ("settledAt" IS NULL))
       AND "version" >= 1);
CREATE UNIQUE INDEX "ErpPaymentInstruction_retry_key" ON "ErpPaymentInstruction"("retryOfInstructionId")
    WHERE "retryOfInstructionId" IS NOT NULL AND "lineState" <> 'WITHDRAWN';

ALTER TABLE "ErpPaymentApproval" ADD CONSTRAINT "ErpPaymentApproval_shape"
    CHECK ("revision" >= 1 AND "decision" IN ('APPROVE', 'RETURN') AND (("decision" = 'RETURN') = ("returnCode" IS NOT NULL)));

-- Live payments are off by construction: an environment other than TEST needs
-- a migration somebody reviews.
ALTER TABLE "ErpPaymentDispatch" ADD CONSTRAINT "ErpPaymentDispatch_test_only" CHECK ("environment" = 'TEST');
ALTER TABLE "ErpPaymentDispatch" ADD CONSTRAINT "ErpPaymentDispatch_shape"
    CHECK ("channel" IN ('BANK_FILE', 'PROVIDER')
       AND (("channel" = 'PROVIDER') = ("provider" IS NOT NULL))
       AND (("channel" = 'BANK_FILE') = ("fileFormat" IS NOT NULL))
       AND (("fileFormat" IS NULL) = ("fileSha256" IS NULL))
       AND "dispatchState" IN ('SENDING', 'SENT', 'REFUSED', 'UNKNOWN')
       AND (("dispatchState" = 'REFUSED') = ("refusalCode" IS NOT NULL))
       AND ("dispatchState" NOT IN ('SENT', 'REFUSED') OR "answeredAt" IS NOT NULL)
       AND "version" >= 1);

ALTER TABLE "ErpPaymentNotice" ADD CONSTRAINT "ErpPaymentNotice_shape"
    CHECK ("noticeState" IN ('ACCEPTED', 'REJECTED', 'SETTLED')
       AND ("noticeState" <> 'REJECTED' OR "noticeCode" IS NOT NULL)
       AND "outcome" IN ('APPLIED', 'NO_CHANGE', 'STALE', 'CONFLICT')
       AND (("noticeSource" = 'PERSON') = ("recordedByUserId" IS NOT NULL))
       AND ("noticeSource" <> 'PERSON' OR "noticeEvidenceRef" IS NOT NULL));

ALTER TABLE "ErpCashBox" ADD CONSTRAINT "ErpCashBox_shape"
    CHECK ("boxStatus" IN ('ACTIVE', 'CLOSED') AND (("boxStatus" = 'CLOSED') = ("closedAt" IS NOT NULL))
       AND (("closedAt" IS NULL) = ("closedByUserId" IS NULL)) AND "version" >= 1);
CREATE UNIQUE INDEX "ErpCashBox_account_key" ON "ErpCashBox"("ledgerAccountId") WHERE "boxStatus" = 'ACTIVE';

ALTER TABLE "ErpCashVoucher" ADD CONSTRAINT "ErpCashVoucher_shape"
    CHECK ("voucherNumber" >= 1 AND "voucherKind" IN ('RECEIPT', 'PAYMENT') AND "amountMinor" BETWEEN 1 AND 2000000000
       AND "voucherStatus" IN ('PROPOSED', 'APPROVED', 'REJECTED')
       AND (("voucherStatus" = 'PROPOSED') = ("decidedAt" IS NULL))
       AND (("decidedAt" IS NULL) = ("decidedByUserId" IS NULL))
       AND ("decidedByUserId" IS NULL OR "decidedByUserId" <> "createdByUserId")
       AND (("voucherStatus" = 'APPROVED') = ("journalId" IS NOT NULL))
       AND (("voucherStatus" = 'REJECTED') = ("voucherRejectCode" IS NOT NULL))
       AND "version" >= 1);

ALTER TABLE "ErpCashCount" ADD CONSTRAINT "ErpCashCount_shape"
    CHECK ("countedMinor" BETWEEN 0 AND 2000000000 AND "varianceMinor" = "countedMinor" - "expectedMinor"
       AND "countStatus" IN ('COUNTED', 'ACCEPTED', 'RECOUNT')
       AND (("countStatus" = 'COUNTED') = ("reviewedAt" IS NULL))
       AND (("reviewedAt" IS NULL) = ("reviewedByUserId" IS NULL))
       AND ("reviewedByUserId" IS NULL OR "reviewedByUserId" <> "countedByUserId" OR "varianceMinor" = 0)
       AND ("countStatus" <> 'ACCEPTED' OR (("varianceMinor" <> 0) = ("journalId" IS NOT NULL AND "varianceCode" IS NOT NULL AND "varianceAccountId" IS NOT NULL)))
       AND ("countStatus" = 'ACCEPTED' OR "journalId" IS NULL)
       AND "version" >= 1);
CREATE UNIQUE INDEX "ErpCashCount_open_key" ON "ErpCashCount"("cashBoxId") WHERE "countStatus" = 'COUNTED';

-- ─── Guards ────────────────────────────────────────────────────────────────
-- Whether two versions of a row agree on the named columns.
CREATE OR REPLACE FUNCTION erp_treasury_same(old_row jsonb, new_row jsonb, keys text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(new_row) AS e(k, v) WHERE k = ANY (keys))
           IS NOT DISTINCT FROM
           (SELECT jsonb_object_agg(k, v) FROM jsonb_each(old_row) AS e(k, v) WHERE k = ANY (keys))
$$;

-- Whether an update only re-wraps ciphertext under a new key (a key-rotation
-- sweep): every other column is as it was.
CREATE OR REPLACE FUNCTION erp_treasury_rewrap(old_row jsonb, new_row jsonb, cols text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT (new_row - cols) = (old_row - cols)
       AND NOT EXISTS (
           SELECT 1 FROM unnest(cols) AS c
            WHERE new_row ->> c IS DISTINCT FROM old_row ->> c
              AND NOT (coalesce(old_row ->> c, '') ~ '^v[12]:' AND coalesce(new_row ->> c, '') ~ '^v[12]:'))
$$;

CREATE OR REPLACE FUNCTION erp_payee_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."payeeStatus" <> 'PENDING' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYEE_FIXED: a payee begins unverified';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['payeeLegalName', 'payeeAccountNumber']) THEN RETURN NEW; END IF;
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['id', 'tenantId', 'bookId', 'payeeKind', 'supplierId', 'payeeLegalName',
            'payeeAccountNumber', 'payeeAccountHash', 'payeeAccountTail', 'payeeBic', 'createdByUserId', 'commandId', 'commandHash', 'createdAt'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."decidedAt" IS NOT NULL AND NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['decidedAt', 'decidedByUserId', 'verifyMethod', 'verifyEvidenceRef'])) THEN
        RAISE EXCEPTION 'ERP_PAYEE_FIXED: another account is another payee';
    END IF;
    IF NOT ((OLD."payeeStatus" = 'PENDING' AND NEW."payeeStatus" IN ('VERIFIED', 'REJECTED', 'RETIRED'))
         OR (OLD."payeeStatus" = 'VERIFIED' AND NEW."payeeStatus" = 'RETIRED')) THEN
        RAISE EXCEPTION 'ERP_PAYEE_FIXED: a payee does not move from % to %', OLD."payeeStatus", NEW."payeeStatus";
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payee_guard BEFORE INSERT OR UPDATE ON "ErpPayee" FOR EACH ROW EXECUTE FUNCTION erp_payee_guard();

CREATE OR REPLACE FUNCTION erp_payment_limit_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."limitStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_LIMIT_FIXED: a limit begins as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['limitStatus', 'decidedByUserId', 'decidedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['limitStatus', 'decidedByUserId', 'decidedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"))
       OR NOT ((OLD."limitStatus" = 'PROPOSED' AND NEW."limitStatus" IN ('IN_FORCE', 'REJECTED'))
            OR (OLD."limitStatus" = 'IN_FORCE' AND NEW."limitStatus" = 'SUPERSEDED')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_LIMIT_FIXED: a changed limit is a new revision';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_limit_guard BEFORE INSERT OR UPDATE ON "ErpPaymentLimit" FOR EACH ROW EXECUTE FUNCTION erp_payment_limit_guard();

CREATE OR REPLACE FUNCTION erp_payment_obligation_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."obligationStatus" <> 'PROPOSED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_FIXED: an amount to pay begins as a proposal';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['obligationLabel']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['obligationStatus', 'decidedByUserId', 'decidedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['obligationStatus', 'decidedByUserId', 'decidedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1
       OR (OLD."decidedAt" IS NOT NULL AND (NEW."decidedAt" IS DISTINCT FROM OLD."decidedAt" OR NEW."decidedByUserId" IS DISTINCT FROM OLD."decidedByUserId"))
       OR NOT ((OLD."obligationStatus" = 'PROPOSED' AND NEW."obligationStatus" IN ('APPROVED', 'REJECTED', 'WITHDRAWN'))
            OR (OLD."obligationStatus" = 'APPROVED' AND NEW."obligationStatus" = 'WITHDRAWN')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_FIXED: a changed amount is a new revision of its source';
    END IF;
    IF NEW."obligationStatus" = 'WITHDRAWN' THEN
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        IF EXISTS (SELECT 1 FROM "ErpPaymentInstruction" i WHERE i."obligationId" = NEW."id"
                    AND i."lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'SETTLED')) THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_IN_BATCH: a payment of it is on its way or made';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_obligation_guard BEFORE INSERT OR UPDATE ON "ErpPaymentObligation" FOR EACH ROW EXECUTE FUNCTION erp_payment_obligation_guard();

CREATE OR REPLACE FUNCTION erp_payment_batch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    n bigint;
    total bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."batchStatus" <> 'PREPARED' OR NEW."version" <> 1 OR NEW."revision" <> 1
           OR NOT (NEW."createdByUserId" = ANY (NEW."preparedByUserIds")) THEN
            RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: a batch begins prepared by its creator';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpBankAccount" a WHERE a."id" = NEW."bankAccountId" AND a."tenantId" = NEW."tenantId"
                        AND a."bookId" = NEW."bookId" AND a."currency" = NEW."currency") THEN
            RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: a batch pays from its book''s own account, in that account''s currency';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['id', 'tenantId', 'bookId', 'bankAccountId', 'batchNumber', 'batchKind', 'currency', 'createdByUserId', 'commandId', 'commandHash', 'createdAt'])
       OR NEW."version" <> OLD."version" + 1
       OR NOT (NEW."preparedByUserIds" @> OLD."preparedByUserIds") THEN
        RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: whose batch it is, and who prepared it, stay on record';
    END IF;
    IF NEW."batchStatus" = 'PREPARED' THEN
        IF OLD."batchStatus" NOT IN ('PREPARED', 'SUBMITTED', 'APPROVED') OR NEW."revision" <> OLD."revision" + 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: an edit makes a new revision, and a released batch takes none';
        END IF;
        RETURN NEW;
    END IF;
    -- Every other step leaves what the batch pays exactly as it was.
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['executionDay', 'revision', 'totalMinor', 'lineCount'])
       OR (OLD."batchStatus" <> 'PREPARED' AND NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['contentHash', 'limitId', 'requiredApprovals', 'submittedByUserId', 'submittedAt', 'preparedByUserIds']))
       OR (OLD."batchStatus" = 'APPROVED' AND NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['approvedAt', 'approvalExpiresAt'])) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: an approved content never changes';
    END IF;
    IF NOT ((OLD."batchStatus" = 'PREPARED' AND NEW."batchStatus" IN ('SUBMITTED', 'CANCELLED'))
         OR (OLD."batchStatus" = 'SUBMITTED' AND NEW."batchStatus" IN ('SUBMITTED', 'APPROVED', 'CANCELLED'))
         OR (OLD."batchStatus" = 'APPROVED' AND NEW."batchStatus" IN ('RELEASED', 'CANCELLED'))) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_BATCH_FIXED: a batch does not move from % to %', OLD."batchStatus", NEW."batchStatus";
    END IF;
    IF NEW."batchStatus" = 'SUBMITTED' AND OLD."batchStatus" = 'PREPARED' THEN
        SELECT count(*), coalesce(sum(i."amountMinor"), 0) INTO n, total FROM "ErpPaymentInstruction" i WHERE i."batchId" = NEW."id" AND i."lineState" = 'PREPARED';
        IF n <> NEW."lineCount" OR total <> NEW."totalMinor" THEN
            RAISE EXCEPTION 'ERP_PAYMENT_BATCH_TOTALS: the batch does not add up to its lines';
        END IF;
    END IF;
    IF (NEW."batchStatus" = 'APPROVED' AND OLD."batchStatus" = 'SUBMITTED') OR NEW."batchStatus" = 'RELEASED' THEN
        SELECT count(*) INTO n FROM "ErpPaymentApproval" a
         WHERE a."batchId" = NEW."id" AND a."revision" = NEW."revision" AND a."decision" = 'APPROVE' AND a."contentHash" = NEW."contentHash"
           AND NOT (a."approverUserId" = ANY (NEW."preparedByUserIds"));
        IF n < NEW."requiredApprovals" THEN
            RAISE EXCEPTION 'ERP_PAYMENT_NOT_APPROVED: this revision has % of % approvals', n, NEW."requiredApprovals";
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_batch_guard BEFORE INSERT OR UPDATE ON "ErpPaymentBatch" FOR EACH ROW EXECUTE FUNCTION erp_payment_batch_guard();

-- What an open item or an obligation still has room for, counting every
-- payment of it that is prepared, sent, unknown or accepted.
CREATE OR REPLACE FUNCTION erp_payment_instruction_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    b RECORD;
    due bigint;
    held bigint;
    other RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."lineState" <> 'PREPARED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_PAYMENT_LINE_FIXED: a payment begins prepared';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        SELECT * INTO b FROM "ErpPaymentBatch" WHERE "id" = NEW."batchId";
        IF b."id" IS NULL OR b."tenantId" <> NEW."tenantId" OR b."bookId" <> NEW."bookId" OR b."currency" <> NEW."currency" OR b."batchStatus" <> 'PREPARED' THEN
            RAISE EXCEPTION 'ERP_PAYMENT_LINE_FIXED: a payment is added to its own book''s batch while that is prepared';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "ErpPayee" p WHERE p."id" = NEW."payeeId" AND p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId" AND p."payeeStatus" = 'VERIFIED') THEN
            RAISE EXCEPTION 'ERP_PAYEE_NOT_VERIFIED: only a verified account is paid';
        END IF;
        IF NEW."itemKind" = 'OPEN_ITEM' THEN
            IF b."batchKind" <> 'SUPPLIER' THEN RAISE EXCEPTION 'ERP_PAYMENT_LINE_FIXED: a % batch pays no open item', b."batchKind"; END IF;
            SELECT -i."signedMinor" - coalesce((SELECT sum(a."amountMinor") FROM "ErpAllocation" a WHERE a."creditItemId" = i."id" AND a."reversedAt" IS NULL), 0)
              INTO due FROM "ErpOpenItem" i JOIN "ErpPayee" p ON p."id" = NEW."payeeId"
             WHERE i."id" = NEW."openItemId" AND i."tenantId" = NEW."tenantId" AND i."bookId" = NEW."bookId" AND i."currency" = NEW."currency"
               AND i."signedMinor" < 0 AND i."supplierId" IS NOT NULL AND i."supplierId" = p."supplierId";
            SELECT coalesce(sum("amountMinor"), 0) INTO held FROM "ErpPaymentInstruction"
             WHERE "openItemId" = NEW."openItemId" AND "lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED');
        ELSE
            SELECT o."amountMinor" INTO due FROM "ErpPaymentObligation" o
             WHERE o."id" = NEW."obligationId" AND o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId" AND o."currency" = NEW."currency"
               AND o."obligationStatus" = 'APPROVED' AND o."obligationKind" = b."batchKind" AND o."payeeId" = NEW."payeeId";
            SELECT coalesce(sum("amountMinor"), 0) INTO held FROM "ErpPaymentInstruction"
             WHERE "obligationId" = NEW."obligationId" AND "lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'SETTLED');
        END IF;
        IF due IS NULL THEN
            RAISE EXCEPTION 'ERP_PAYMENT_ITEM_INVALID: that is not a payable of this book, payee and currency';
        END IF;
        IF held + NEW."amountMinor" > due THEN
            RAISE EXCEPTION 'ERP_PAYMENT_EXCEEDS: % is still to pay, less % already in payments', due, held;
        END IF;
        IF NEW."retryOfInstructionId" IS NOT NULL THEN
            SELECT * INTO other FROM "ErpPaymentInstruction" WHERE "id" = NEW."retryOfInstructionId";
            IF other."id" IS NULL OR other."tenantId" <> NEW."tenantId" OR other."lineState" NOT IN ('REJECTED', 'RETURNED')
               OR other."openItemId" IS DISTINCT FROM NEW."openItemId" OR other."obligationId" IS DISTINCT FROM NEW."obligationId" THEN
                RAISE EXCEPTION 'ERP_PAYMENT_RETRY_INVALID: only a rejected or returned payment of the same item is paid again';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['remittanceText']) THEN RETURN NEW; END IF;
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['id', 'tenantId', 'bookId', 'batchId', 'position', 'itemKind', 'openItemId', 'obligationId', 'payeeId',
            'amountMinor', 'currency', 'endToEndRef', 'remittanceText', 'retryOfInstructionId', 'createdAt'])
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_PAYMENT_LINE_FIXED: whom a payment pays, and how much, never changes';
    END IF;
    IF NOT ((OLD."lineState" = 'PREPARED' AND NEW."lineState" IN ('DISPATCHED', 'WITHDRAWN'))
         OR (OLD."lineState" = 'DISPATCHED' AND NEW."lineState" IN ('DISPATCHED', 'ACCEPTED', 'REJECTED', 'UNKNOWN', 'SETTLED'))
         OR (OLD."lineState" = 'UNKNOWN' AND NEW."lineState" IN ('UNKNOWN', 'ACCEPTED', 'REJECTED', 'SETTLED'))
         OR (OLD."lineState" = 'ACCEPTED' AND NEW."lineState" IN ('ACCEPTED', 'REJECTED', 'UNKNOWN', 'SETTLED'))
         OR (OLD."lineState" = 'REJECTED' AND NEW."lineState" IN ('UNKNOWN', 'SETTLED'))
         OR (OLD."lineState" = 'SETTLED' AND NEW."lineState" IN ('RETURNED', 'ACCEPTED'))
         OR (OLD."lineState" = 'RETURNED' AND NEW."lineState" = 'SETTLED')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_LINE_FIXED: a payment does not move from % to %', OLD."lineState", NEW."lineState";
    END IF;
    IF OLD."lineState" = 'PREPARED' THEN
        SELECT * INTO b FROM "ErpPaymentBatch" WHERE "id" = NEW."batchId";
        IF (NEW."lineState" = 'DISPATCHED' AND (b."batchStatus" <> 'RELEASED' OR NOT EXISTS (SELECT 1 FROM "ErpPaymentDispatch" d WHERE d."batchId" = NEW."batchId")))
           OR (NEW."lineState" = 'WITHDRAWN' AND b."batchStatus" NOT IN ('PREPARED', 'CANCELLED')) THEN
            RAISE EXCEPTION 'ERP_PAYMENT_NOT_RELEASED: a payment leaves with its released batch, and is withdrawn before that';
        END IF;
    END IF;
    -- Cash clears a payment only through an approved bank match (P20.3).
    IF NEW."lineState" = 'SETTLED' AND OLD."lineState" <> 'SETTLED' AND NOT EXISTS (
        SELECT 1 FROM "ErpBankMatch" m WHERE m."id" = NEW."settledMatchId" AND m."tenantId" = NEW."tenantId" AND m."bookId" = NEW."bookId" AND m."matchStatus" = 'APPROVED') THEN
        RAISE EXCEPTION 'ERP_PAYMENT_SETTLEMENT_UNPROVEN: a payment is settled by an approved bank match';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_instruction_guard BEFORE INSERT OR UPDATE ON "ErpPaymentInstruction" FOR EACH ROW EXECUTE FUNCTION erp_payment_instruction_guard();

CREATE OR REPLACE FUNCTION erp_payment_approval_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    b RECORD;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_PAYMENT_APPROVAL_FIXED: a decision is written once';
    END IF;
    SELECT * INTO b FROM "ErpPaymentBatch" WHERE "id" = NEW."batchId" FOR SHARE;
    IF b."id" IS NULL OR b."tenantId" <> NEW."tenantId" OR b."batchStatus" <> 'SUBMITTED' OR b."revision" <> NEW."revision"
       OR b."contentHash" IS DISTINCT FROM NEW."contentHash" THEN
        RAISE EXCEPTION 'ERP_PAYMENT_APPROVAL_STALE: a decision is about the revision submitted';
    END IF;
    IF NEW."approverUserId" = ANY (b."preparedByUserIds") THEN
        RAISE EXCEPTION 'ERP_PAYMENT_SELF_APPROVAL: whoever prepared a batch does not decide it';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_approval_guard BEFORE INSERT OR UPDATE ON "ErpPaymentApproval" FOR EACH ROW EXECUTE FUNCTION erp_payment_approval_guard();

CREATE OR REPLACE FUNCTION erp_payment_dispatch_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."version" <> 1 OR NOT EXISTS (SELECT 1 FROM "ErpPaymentBatch" b WHERE b."id" = NEW."batchId" AND b."tenantId" = NEW."tenantId"
                AND b."batchStatus" = 'RELEASED' AND b."contentHash" = NEW."contentHash" AND b."releasedByUserId" = NEW."sentByUserId") THEN
            RAISE EXCEPTION 'ERP_PAYMENT_NOT_RELEASED: only a released batch is sent, by whoever released it';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['dispatchState', 'refusalCode', 'providerBatchRef', 'answeredAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['dispatchState', 'refusalCode', 'providerBatchRef', 'answeredAt', 'version'])
       OR NEW."version" <> OLD."version" + 1
       OR NOT ((OLD."dispatchState" = 'SENDING' AND NEW."dispatchState" IN ('SENT', 'REFUSED', 'UNKNOWN'))
            OR (OLD."dispatchState" = 'UNKNOWN' AND NEW."dispatchState" = 'SENT')) THEN
        RAISE EXCEPTION 'ERP_PAYMENT_DISPATCH_FIXED: a dispatch only gains its answer';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_dispatch_guard BEFORE INSERT OR UPDATE ON "ErpPaymentDispatch" FOR EACH ROW EXECUTE FUNCTION erp_payment_dispatch_guard();

CREATE OR REPLACE FUNCTION erp_payment_notice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ERP_PAYMENT_NOTICE_FIXED: a notice is written once';
END;
$$;
CREATE TRIGGER erp_payment_notice_guard BEFORE UPDATE ON "ErpPaymentNotice" FOR EACH ROW EXECUTE FUNCTION erp_payment_notice_guard();

CREATE OR REPLACE FUNCTION erp_cash_box_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NOT erp_treasury_same(to_jsonb(OLD), to_jsonb(NEW), ARRAY['id', 'tenantId', 'bookId', 'currency', 'ledgerAccountId', 'createdByUserId', 'createdAt'])
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_CASH_BOX_FIXED: a box keeps its account and currency';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cash_box_guard BEFORE UPDATE ON "ErpCashBox" FOR EACH ROW EXECUTE FUNCTION erp_cash_box_guard();

CREATE OR REPLACE FUNCTION erp_cash_voucher_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."voucherStatus" <> 'PROPOSED' OR NEW."version" <> 1 OR NOT EXISTS (
            SELECT 1 FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId"
               AND b."currency" = NEW."currency" AND b."boxStatus" = 'ACTIVE') THEN
            RAISE EXCEPTION 'ERP_CASH_VOUCHER_FIXED: a voucher begins as a proposal on an open box';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['voucherMemo']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['voucherStatus', 'voucherRejectCode', 'journalId', 'decidedByUserId', 'decidedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['voucherStatus', 'voucherRejectCode', 'journalId', 'decidedByUserId', 'decidedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1 OR OLD."voucherStatus" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'ERP_CASH_VOUCHER_FIXED: a decided voucher never changes; reverse its journal';
    END IF;
    IF NEW."voucherStatus" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
         WHERE j."id" = NEW."journalId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND s."sourceSystem" = 'ERP_CASH' AND s."sourceId" = NEW."id") THEN
        RAISE EXCEPTION 'ERP_CASH_VOUCHER_JOURNAL: an approved voucher has its own posted journal';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cash_voucher_guard BEFORE INSERT OR UPDATE ON "ErpCashVoucher" FOR EACH ROW EXECUTE FUNCTION erp_cash_voucher_guard();

CREATE OR REPLACE FUNCTION erp_cash_count_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    keeper text;
BEGIN
    SELECT b."custodianUserId" INTO keeper FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."tenantId" = NEW."tenantId" AND b."bookId" = NEW."bookId" AND b."currency" = NEW."currency";
    IF TG_OP = 'INSERT' THEN
        IF keeper IS NULL OR NOT EXISTS (SELECT 1 FROM "ErpCashBox" b WHERE b."id" = NEW."cashBoxId" AND b."boxStatus" = 'ACTIVE') OR NEW."countStatus" <> 'COUNTED' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_CASH_COUNT_FIXED: a count is of the book''s own box and begins unreviewed';
        END IF;
        IF NEW."countedByUserId" = keeper THEN
            RAISE EXCEPTION 'ERP_CASH_COUNT_NOT_INDEPENDENT: whoever keeps the drawer does not count it';
        END IF;
        RETURN NEW;
    END IF;
    IF erp_treasury_rewrap(to_jsonb(OLD), to_jsonb(NEW), ARRAY['countNote']) THEN RETURN NEW; END IF;
    IF (to_jsonb(NEW) - ARRAY['countStatus', 'varianceCode', 'varianceAccountId', 'journalId', 'reviewedByUserId', 'reviewedAt', 'version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['countStatus', 'varianceCode', 'varianceAccountId', 'journalId', 'reviewedByUserId', 'reviewedAt', 'version'])
       OR NEW."version" <> OLD."version" + 1 OR OLD."countStatus" <> 'COUNTED' THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_FIXED: a count never changes; count again';
    END IF;
    IF NEW."reviewedByUserId" = keeper THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_NOT_INDEPENDENT: whoever keeps the drawer does not review its count';
    END IF;
    IF NEW."journalId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "ErpJournal" j JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
         WHERE j."id" = NEW."journalId" AND j."bookId" = NEW."bookId" AND j."status" = 'POSTED' AND s."sourceSystem" = 'ERP_CASH' AND s."sourceId" = NEW."id") THEN
        RAISE EXCEPTION 'ERP_CASH_COUNT_JOURNAL: a variance has its own posted journal';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_cash_count_guard BEFORE INSERT OR UPDATE ON "ErpCashCount" FOR EACH ROW EXECUTE FUNCTION erp_cash_count_guard();

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpPayee", "ErpPaymentLimit", "ErpPaymentObligation", "ErpPaymentBatch", "ErpPaymentInstruction",
            "ErpPaymentDispatch", "ErpCashBox", "ErpCashVoucher", "ErpCashCount" TO app_user;
        GRANT SELECT, INSERT ON "ErpPaymentApproval", "ErpPaymentNotice" TO app_user;
        REVOKE UPDATE ON "ErpPaymentApproval", "ErpPaymentNotice" FROM app_user;
        REVOKE DELETE ON "ErpPayee", "ErpPaymentLimit", "ErpPaymentObligation", "ErpPaymentBatch", "ErpPaymentInstruction", "ErpPaymentApproval", "ErpPaymentDispatch", "ErpPaymentNotice", "ErpCashBox", "ErpCashVoucher", "ErpCashCount" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpPayee', 'ErpPaymentLimit', 'ErpPaymentObligation', 'ErpPaymentBatch', 'ErpPaymentInstruction', 'ErpPaymentApproval',
        'ErpPaymentDispatch', 'ErpPaymentNotice', 'ErpCashBox', 'ErpCashVoucher', 'ErpCashCount']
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
