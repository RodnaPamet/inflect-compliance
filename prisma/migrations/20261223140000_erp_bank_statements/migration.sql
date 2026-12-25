-- Inflect Business P20.1a: bank accounts, statements and movements of an ERP book.

-- CreateTable
CREATE TABLE "ErpBankAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "accountLabel" TEXT NOT NULL,
    "identifierKind" TEXT NOT NULL,
    "bankIdentifier" TEXT NOT NULL,
    "bankIdentifierHash" TEXT NOT NULL,
    "bankIdentifierTail" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "ledgerAccountId" TEXT NOT NULL,
    "accountStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankStatementProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "profileLabel" TEXT NOT NULL,
    "profileLabelKey" TEXT NOT NULL,
    "mappingJson" JSONB NOT NULL,
    "mappingHash" TEXT NOT NULL,
    "profileStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ErpBankStatementProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankStatement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "statementSource" TEXT NOT NULL,
    "statementKey" TEXT NOT NULL,
    "commandHash" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "profileId" TEXT,
    "mappingHash" TEXT,
    "fileSha256" TEXT,
    "feedConnectionId" TEXT,
    "periodFrom" DATE NOT NULL,
    "periodTo" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "openingMinor" INTEGER NOT NULL,
    "closingMinor" INTEGER NOT NULL,
    "creditMinor" INTEGER NOT NULL,
    "debitMinor" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "importedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankStatementLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "bookingDay" DATE NOT NULL,
    "valueDay" DATE NOT NULL,
    "signedMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "externalTransactionId" TEXT,
    "paymentReference" TEXT,
    "balanceAfterMinor" INTEGER,
    "bankNarrative" TEXT,
    "payerText" TEXT,
    "payerIdentifier" TEXT,
    "payerIdentifierHash" TEXT,
    "payerIdentifierTail" TEXT,
    "originalLineText" TEXT NOT NULL,
    "lineState" TEXT NOT NULL,
    "reviewCode" TEXT,
    "candidateMovementId" TEXT,
    "movementId" TEXT,
    "identityDecision" TEXT,
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankStatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErpBankMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "firstLineId" TEXT NOT NULL,
    "firstSource" TEXT NOT NULL,
    "bookingDay" DATE NOT NULL,
    "valueDay" DATE NOT NULL,
    "signedMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "externalTransactionId" TEXT,
    "paymentReference" TEXT,
    "duplicateOfMovementId" TEXT,
    "duplicateByUserId" TEXT,
    "duplicateAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErpBankMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ErpBankAccount_tenantId_bookId_accountStatus_idx" ON "ErpBankAccount"("tenantId", "bookId", "accountStatus");

-- CreateIndex
CREATE INDEX "ErpBankAccount_tenantId_bankIdentifierHash_idx" ON "ErpBankAccount"("tenantId", "bankIdentifierHash");

-- CreateIndex
CREATE INDEX "ErpBankAccount_tenantId_ledgerAccountId_idx" ON "ErpBankAccount"("tenantId", "ledgerAccountId");

-- CreateIndex
CREATE INDEX "ErpBankStatementProfile_tenantId_bookId_profileStatus_idx" ON "ErpBankStatementProfile"("tenantId", "bookId", "profileStatus");

-- CreateIndex
CREATE INDEX "ErpBankStatement_bankAccountId_idx" ON "ErpBankStatement"("bankAccountId");

-- CreateIndex
CREATE INDEX "ErpBankStatement_tenantId_bankAccountId_periodTo_idx" ON "ErpBankStatement"("tenantId", "bankAccountId", "periodTo");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankStatement_tenantId_bankAccountId_statementKey_key" ON "ErpBankStatement"("tenantId", "bankAccountId", "statementKey");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankStatement_tenantId_bankAccountId_contentHash_key" ON "ErpBankStatement"("tenantId", "bankAccountId", "contentHash");

-- CreateIndex
CREATE INDEX "ErpBankStatementLine_tenantId_bankAccountId_bookingDay_idx" ON "ErpBankStatementLine"("tenantId", "bankAccountId", "bookingDay");

-- CreateIndex
CREATE INDEX "ErpBankStatementLine_tenantId_bankAccountId_lineState_idx" ON "ErpBankStatementLine"("tenantId", "bankAccountId", "lineState");

-- CreateIndex
CREATE INDEX "ErpBankStatementLine_movementId_idx" ON "ErpBankStatementLine"("movementId");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankStatementLine_statementId_lineNo_key" ON "ErpBankStatementLine"("statementId", "lineNo");

-- CreateIndex
CREATE INDEX "ErpBankMovement_bankAccountId_idx" ON "ErpBankMovement"("bankAccountId");

-- CreateIndex
CREATE INDEX "ErpBankMovement_duplicateOfMovementId_idx" ON "ErpBankMovement"("duplicateOfMovementId");

-- CreateIndex
CREATE INDEX "ErpBankMovement_tenantId_bankAccountId_bookingDay_idx" ON "ErpBankMovement"("tenantId", "bankAccountId", "bookingDay");

-- CreateIndex
CREATE INDEX "ErpBankMovement_tenantId_bookId_bookingDay_idx" ON "ErpBankMovement"("tenantId", "bookId", "bookingDay");

-- CreateIndex
CREATE UNIQUE INDEX "ErpBankMovement_tenantId_firstLineId_key" ON "ErpBankMovement"("tenantId", "firstLineId");

-- AddForeignKey
ALTER TABLE "ErpBankAccount" ADD CONSTRAINT "ErpBankAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatementProfile" ADD CONSTRAINT "ErpBankStatementProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatement" ADD CONSTRAINT "ErpBankStatement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatement" ADD CONSTRAINT "ErpBankStatement_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "ErpBankAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatementLine" ADD CONSTRAINT "ErpBankStatementLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatementLine" ADD CONSTRAINT "ErpBankStatementLine_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "ErpBankStatement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankStatementLine" ADD CONSTRAINT "ErpBankStatementLine_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES "ErpBankMovement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMovement" ADD CONSTRAINT "ErpBankMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ErpBankMovement" ADD CONSTRAINT "ErpBankMovement_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "ErpBankAccount"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- ─── Uniqueness the schema language cannot say ─────────────────────────────
-- One live bank account per identifier and currency, and per ledger account:
-- a statement's closing balance is tied to one account of the ledger.
CREATE UNIQUE INDEX "ErpBankAccount_live_identifier_key" ON "ErpBankAccount"("tenantId", "bankIdentifierHash", "currency") WHERE "accountStatus" = 'ACTIVE';
CREATE UNIQUE INDEX "ErpBankAccount_live_ledger_account_key" ON "ErpBankAccount"("tenantId", "ledgerAccountId") WHERE "accountStatus" = 'ACTIVE';
CREATE UNIQUE INDEX "ErpBankStatementProfile_live_label_key" ON "ErpBankStatementProfile"("tenantId", "bookId", "profileLabelKey") WHERE "profileStatus" = 'ACTIVE';
-- The bank's own transaction id names one movement of an account, and two
-- lines of one statement are never one movement: the statement's balance
-- counts both.
CREATE UNIQUE INDEX "ErpBankMovement_external_id_key" ON "ErpBankMovement"("tenantId", "bankAccountId", "externalTransactionId") WHERE "externalTransactionId" IS NOT NULL;
CREATE UNIQUE INDEX "ErpBankStatementLine_movement_once_per_statement_key" ON "ErpBankStatementLine"("statementId", "movementId") WHERE "movementId" IS NOT NULL;

-- ─── Shapes ────────────────────────────────────────────────────────────────
ALTER TABLE "ErpBankAccount" ADD CONSTRAINT "ErpBankAccount_shape"
    CHECK (char_length("accountLabel") BETWEEN 1 AND 80
       AND "identifierKind" IN ('IBAN', 'LOCAL')
       AND "bankIdentifierTail" ~ '^[A-Z0-9]{1,4}$'
       AND "currency" ~ '^[A-Z]{3}$'
       AND (("accountStatus" = 'ACTIVE' AND "closedAt" IS NULL AND "closedByUserId" IS NULL)
         OR ("accountStatus" = 'CLOSED' AND "closedAt" IS NOT NULL AND "closedByUserId" IS NOT NULL))
       AND "version" >= 1);

ALTER TABLE "ErpBankStatementProfile" ADD CONSTRAINT "ErpBankStatementProfile_shape"
    CHECK (char_length("profileLabel") BETWEEN 1 AND 80
       AND char_length("profileLabelKey") BETWEEN 1 AND 80
       AND "mappingHash" ~ '^[0-9a-f]{64}$'
       AND "profileStatus" IN ('ACTIVE', 'ARCHIVED')
       AND "version" >= 1);

-- The statement equation: opening plus credits less debits is the closing.
ALTER TABLE "ErpBankStatement" ADD CONSTRAINT "ErpBankStatement_shape"
    CHECK ("statementSource" IN ('FILE', 'FEED')
       AND char_length("statementKey") BETWEEN 8 AND 200
       AND "commandHash" ~ '^[0-9a-f]{64}$'
       AND "contentHash" ~ '^[0-9a-f]{64}$'
       AND ("mappingHash" IS NULL OR "mappingHash" ~ '^[0-9a-f]{64}$')
       AND ("fileSha256" IS NULL OR "fileSha256" ~ '^[0-9a-f]{64}$')
       AND (("statementSource" = 'FILE') = ("profileId" IS NOT NULL AND "mappingHash" IS NOT NULL AND "fileSha256" IS NOT NULL))
       AND (("statementSource" = 'FEED') = ("feedConnectionId" IS NOT NULL))
       AND "periodFrom" <= "periodTo"
       AND "currency" ~ '^[A-Z]{3}$'
       AND "openingMinor" BETWEEN -2000000000 AND 2000000000
       AND "closingMinor" BETWEEN -2000000000 AND 2000000000
       AND "creditMinor" BETWEEN 0 AND 2000000000
       AND "debitMinor" BETWEEN 0 AND 2000000000
       AND "lineCount" BETWEEN 0 AND 5000
       AND "openingMinor"::bigint + "creditMinor"::bigint - "debitMinor"::bigint = "closingMinor"::bigint);

ALTER TABLE "ErpBankStatementLine" ADD CONSTRAINT "ErpBankStatementLine_shape"
    CHECK ("lineNo" BETWEEN 1 AND 5000
       AND "signedMinor" BETWEEN -2000000000 AND 2000000000 AND "signedMinor" <> 0
       AND "currency" ~ '^[A-Z]{3}$'
       AND ("externalTransactionId" IS NULL OR char_length("externalTransactionId") BETWEEN 1 AND 120)
       AND (("payerIdentifierHash" IS NULL) = ("payerIdentifierTail" IS NULL))
       AND "lineState" IN ('NEW', 'SAME', 'REVIEW')
       AND (("lineState" = 'REVIEW') = ("reviewCode" IS NOT NULL))
       AND ("reviewCode" IS NULL OR "reviewCode" IN ('POSSIBLE_DUPLICATE', 'ID_REUSED'))
       AND ("candidateMovementId" IS NULL OR "lineState" = 'REVIEW')
       AND ("lineState" = 'REVIEW' OR ("movementId" IS NOT NULL AND "identityDecision" IS NULL AND "decidedAt" IS NULL AND "decidedByUserId" IS NULL))
       AND ("lineState" <> 'REVIEW'
            OR ("identityDecision" IS NULL AND "movementId" IS NULL AND "decidedAt" IS NULL AND "decidedByUserId" IS NULL)
            OR ("identityDecision" IS NOT NULL AND "identityDecision" IN ('SAME', 'DISTINCT') AND "movementId" IS NOT NULL
                AND "decidedAt" IS NOT NULL AND "decidedByUserId" IS NOT NULL)));

ALTER TABLE "ErpBankMovement" ADD CONSTRAINT "ErpBankMovement_shape"
    CHECK ("firstSource" IN ('FILE', 'FEED')
       AND "signedMinor" BETWEEN -2000000000 AND 2000000000 AND "signedMinor" <> 0
       AND "currency" ~ '^[A-Z]{3}$'
       AND ("externalTransactionId" IS NULL OR char_length("externalTransactionId") BETWEEN 1 AND 120)
       AND (("duplicateOfMovementId" IS NULL) = ("duplicateByUserId" IS NULL))
       AND (("duplicateOfMovementId" IS NULL) = ("duplicateAt" IS NULL))
       AND ("duplicateOfMovementId" IS NULL OR "duplicateOfMovementId" <> "id"));

-- ─── A bank account: what it is never changes; closed, and opened again ────
CREATE OR REPLACE FUNCTION erp_bank_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."accountStatus" <> 'ACTIVE' OR NEW."version" <> 1 THEN
            RAISE EXCEPTION 'ERP_BANK_ACCOUNT_FIXED: a bank account begins active';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM "ErpAccount" a
             WHERE a."id" = NEW."ledgerAccountId" AND a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId"
               AND a."controlKind" = 'BANK' AND a."kind" = 'POSTING'
               AND (a."currency" IS NULL OR a."currency" = NEW."currency")) THEN
            RAISE EXCEPTION 'ERP_BANK_LEDGER_ACCOUNT: a bank account is kept by a BANK control account of its book, in its currency';
        END IF;
        RETURN NEW;
    END IF;
    -- A key-rotation sweep re-wrapping the identifier's ciphertext.
    IF (to_jsonb(NEW) - 'bankIdentifier') = (to_jsonb(OLD) - 'bankIdentifier')
       AND OLD."bankIdentifier" ~ '^v[12]:' AND (NEW."bankIdentifier" ~ '^v2:' OR (OLD."bankIdentifier" ~ '^v1:' AND NEW."bankIdentifier" ~ '^v1:')) THEN
        RETURN NEW;
    END IF;
    -- Opened again under its own statements, never as a second account.
    IF OLD."accountStatus" = 'CLOSED' AND (NEW."accountStatus" <> 'ACTIVE' OR NEW."accountLabel" <> OLD."accountLabel") THEN
        RAISE EXCEPTION 'ERP_BANK_ACCOUNT_FIXED: a closed bank account is only opened again';
    END IF;
    IF (to_jsonb(NEW) - 'accountLabel' - 'accountStatus' - 'closedAt' - 'closedByUserId' - 'version')
       IS DISTINCT FROM (to_jsonb(OLD) - 'accountLabel' - 'accountStatus' - 'closedAt' - 'closedByUserId' - 'version')
       OR NEW."version" <> OLD."version" + 1 THEN
        RAISE EXCEPTION 'ERP_BANK_ACCOUNT_FIXED: only the label changes, or the account is closed or opened again';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_account_guard ON "ErpBankAccount";
CREATE TRIGGER erp_bank_account_guard BEFORE INSERT OR UPDATE ON "ErpBankAccount"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_account_guard();

-- ─── A statement: written once, for its account, and it adds up ────────────
CREATE OR REPLACE FUNCTION erp_bank_statement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'ERP_BANK_STATEMENT_FIXED: a bank statement never changes';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "ErpBankAccount" a
         WHERE a."id" = NEW."bankAccountId" AND a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId"
           AND a."currency" = NEW."currency" AND a."accountStatus" = 'ACTIVE') THEN
        RAISE EXCEPTION 'ERP_BANK_STATEMENT_FIXED: a statement is one active bank account''s, in its currency';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_statement_guard ON "ErpBankStatement";
CREATE TRIGGER erp_bank_statement_guard BEFORE INSERT OR UPDATE ON "ErpBankStatement"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_statement_guard();

CREATE OR REPLACE FUNCTION erp_bank_statement_sums() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    agg RECORD;
BEGIN
    SELECT count(*) AS n,
           coalesce(sum("signedMinor") FILTER (WHERE "signedMinor" > 0), 0) AS c,
           coalesce(-sum("signedMinor") FILTER (WHERE "signedMinor" < 0), 0) AS d
      INTO agg FROM "ErpBankStatementLine" WHERE "statementId" = NEW."id";
    IF agg.n <> NEW."lineCount" OR agg.c <> NEW."creditMinor" OR agg.d <> NEW."debitMinor" THEN
        RAISE EXCEPTION 'ERP_BANK_STATEMENT_UNBALANCED: the lines are not the statement''s';
    END IF;
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_statement_sums ON "ErpBankStatement";
CREATE CONSTRAINT TRIGGER erp_bank_statement_sums AFTER INSERT ON "ErpBankStatement"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_bank_statement_sums();

-- ─── A line: written with its statement; a REVIEW line is decided once ─────
-- A mistaken SAME hides a real transaction, so it is corrected to DISTINCT,
-- which gives the line a movement of its own; a mistaken DISTINCT is corrected
-- by marking the movement as a duplicate.
CREATE OR REPLACE FUNCTION erp_bank_statement_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    s RECORD;
    m RECORD;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT * INTO s FROM "ErpBankStatement" WHERE "id" = NEW."statementId";
        IF s."id" IS NULL OR s."tenantId" <> NEW."tenantId" OR s."bankAccountId" <> NEW."bankAccountId"
           OR s."currency" <> NEW."currency" OR NEW."bookingDay" < s."periodFrom" OR NEW."bookingDay" > s."periodTo" THEN
            RAISE EXCEPTION 'ERP_BANK_LINE_FIXED: a line is its statement''s, in its days and currency';
        END IF;
        IF NEW."identityDecision" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_BANK_LINE_FIXED: a line in review begins undecided';
        END IF;
    ELSE
        IF (to_jsonb(NEW) - 'bankNarrative' - 'payerText' - 'payerIdentifier' - 'originalLineText' - 'paymentReference')
               = (to_jsonb(OLD) - 'bankNarrative' - 'payerText' - 'payerIdentifier' - 'originalLineText' - 'paymentReference')
           AND (NEW."paymentReference" IS NOT DISTINCT FROM OLD."paymentReference"
                OR (OLD."paymentReference" ~ '^v[12]:' AND (NEW."paymentReference" ~ '^v2:' OR (OLD."paymentReference" ~ '^v1:' AND NEW."paymentReference" ~ '^v1:'))))
           AND (NEW."bankNarrative" IS NOT DISTINCT FROM OLD."bankNarrative"
                OR (OLD."bankNarrative" ~ '^v[12]:' AND (NEW."bankNarrative" ~ '^v2:' OR (OLD."bankNarrative" ~ '^v1:' AND NEW."bankNarrative" ~ '^v1:'))))
           AND (NEW."payerText" IS NOT DISTINCT FROM OLD."payerText"
                OR (OLD."payerText" ~ '^v[12]:' AND (NEW."payerText" ~ '^v2:' OR (OLD."payerText" ~ '^v1:' AND NEW."payerText" ~ '^v1:'))))
           AND (NEW."payerIdentifier" IS NOT DISTINCT FROM OLD."payerIdentifier"
                OR (OLD."payerIdentifier" ~ '^v[12]:' AND (NEW."payerIdentifier" ~ '^v2:' OR (OLD."payerIdentifier" ~ '^v1:' AND NEW."payerIdentifier" ~ '^v1:'))))
           AND (NEW."originalLineText" IS NOT DISTINCT FROM OLD."originalLineText"
                OR (OLD."originalLineText" ~ '^v[12]:' AND (NEW."originalLineText" ~ '^v2:' OR (OLD."originalLineText" ~ '^v1:' AND NEW."originalLineText" ~ '^v1:')))) THEN
            RETURN NEW;
        END IF;
        IF OLD."lineState" <> 'REVIEW' OR NEW."identityDecision" IS NULL
           OR (OLD."identityDecision" IS NOT NULL
               AND NOT (OLD."identityDecision" = 'SAME' AND NEW."identityDecision" = 'DISTINCT' AND NEW."movementId" <> OLD."movementId"))
           OR (to_jsonb(NEW) - 'identityDecision' - 'movementId' - 'decidedByUserId' - 'decidedAt')
              IS DISTINCT FROM (to_jsonb(OLD) - 'identityDecision' - 'movementId' - 'decidedByUserId' - 'decidedAt') THEN
            RAISE EXCEPTION 'ERP_BANK_LINE_FIXED: a statement line never changes; one in review is decided once';
        END IF;
    END IF;
    IF NEW."movementId" IS NOT NULL THEN
        SELECT * INTO m FROM "ErpBankMovement" WHERE "id" = NEW."movementId";
        IF m."id" IS NULL OR m."tenantId" <> NEW."tenantId" OR m."bankAccountId" <> NEW."bankAccountId"
           OR m."signedMinor" <> NEW."signedMinor" OR m."currency" <> NEW."currency" THEN
            RAISE EXCEPTION 'ERP_BANK_LINE_FIXED: a line is a movement of its account, of its amount';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_statement_line_guard ON "ErpBankStatementLine";
CREATE TRIGGER erp_bank_statement_line_guard BEFORE INSERT OR UPDATE ON "ErpBankStatementLine"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_statement_line_guard();

-- ─── A movement: written once; a repeated one is marked as such ────────────
-- A mark names a transaction of the same account and amount that stands on
-- its own, and which no statement carries beside it: a statement's closing
-- balance counts both of its lines.
CREATE OR REPLACE FUNCTION erp_bank_movement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'paymentReference') = (to_jsonb(OLD) - 'paymentReference')
           AND OLD."paymentReference" ~ '^v[12]:' AND (NEW."paymentReference" ~ '^v2:' OR (OLD."paymentReference" ~ '^v1:' AND NEW."paymentReference" ~ '^v1:')) THEN
            RETURN NEW;
        END IF;
        IF (to_jsonb(NEW) - 'duplicateOfMovementId' - 'duplicateByUserId' - 'duplicateAt')
           IS DISTINCT FROM (to_jsonb(OLD) - 'duplicateOfMovementId' - 'duplicateByUserId' - 'duplicateAt')
           OR (OLD."duplicateOfMovementId" IS NULL) = (NEW."duplicateOfMovementId" IS NULL) THEN
            RAISE EXCEPTION 'ERP_BANK_MOVEMENT_FIXED: a bank movement never changes; it is only marked as a duplicate, or the mark is taken off';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('erp-bank:' || NEW."bankAccountId"));
        IF NEW."duplicateOfMovementId" IS NOT NULL THEN
            IF NOT EXISTS (
                SELECT 1 FROM "ErpBankMovement" o
                 WHERE o."id" = NEW."duplicateOfMovementId" AND o."tenantId" = NEW."tenantId" AND o."bankAccountId" = NEW."bankAccountId"
                   AND o."signedMinor" = NEW."signedMinor" AND o."currency" = NEW."currency" AND o."duplicateOfMovementId" IS NULL)
               OR EXISTS (SELECT 1 FROM "ErpBankMovement" d WHERE d."duplicateOfMovementId" = NEW."id")
               OR EXISTS (
                SELECT 1 FROM "ErpBankStatementLine" a JOIN "ErpBankStatementLine" b ON b."statementId" = a."statementId"
                 WHERE a."movementId" = NEW."id" AND b."movementId" = NEW."duplicateOfMovementId") THEN
                RAISE EXCEPTION 'ERP_BANK_MOVEMENT_FIXED: a duplicate repeats one transaction of its account and amount, never one its own statement also carries';
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."duplicateOfMovementId" IS NOT NULL THEN
        RAISE EXCEPTION 'ERP_BANK_MOVEMENT_FIXED: a movement begins as a transaction of its own';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "ErpBankAccount" a
         WHERE a."id" = NEW."bankAccountId" AND a."tenantId" = NEW."tenantId" AND a."bookId" = NEW."bookId"
           AND a."currency" = NEW."currency") THEN
        RAISE EXCEPTION 'ERP_BANK_MOVEMENT_FIXED: a movement is one bank account''s, in its currency';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS erp_bank_movement_guard ON "ErpBankMovement";
CREATE TRIGGER erp_bank_movement_guard BEFORE INSERT OR UPDATE ON "ErpBankMovement"
    FOR EACH ROW EXECUTE FUNCTION erp_bank_movement_guard();

-- Primary accounting documents: the application deletes none.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_user') THEN
        GRANT SELECT, INSERT, UPDATE ON "ErpBankAccount", "ErpBankStatementProfile", "ErpBankStatementLine", "ErpBankMovement" TO app_user;
        GRANT SELECT, INSERT ON "ErpBankStatement" TO app_user;
        REVOKE UPDATE ON "ErpBankStatement" FROM app_user;
        REVOKE DELETE ON "ErpBankAccount", "ErpBankStatementProfile", "ErpBankStatement", "ErpBankStatementLine", "ErpBankMovement" FROM app_user;
    END IF;
END
$$;

-- ─── Row-level security ────────────────────────────────────────────────────
DO $$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ErpBankAccount', 'ErpBankStatementProfile', 'ErpBankStatement', 'ErpBankStatementLine', 'ErpBankMovement']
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
