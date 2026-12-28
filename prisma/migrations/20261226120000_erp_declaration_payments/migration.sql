-- Inflect Business P24.3: what an approved declaration says the month owes,
-- and what an approved run pays each person, become amounts to pay (P21).
-- Both start as proposals somebody else approves. Nothing here pays anybody,
-- and no filing outcome moves a payment.

-- ─── Several live amounts of one declaration key ───────────────────────────

-- A later declaration of a month proposes only the difference, so the earlier
-- amount stays live beside it. Every other source keeps one live amount a key.
-- What replaces the rule for this source is the sum held below.
DROP INDEX "ErpPaymentObligation_live_source_key";
CREATE UNIQUE INDEX "ErpPaymentObligation_live_source_key" ON "ErpPaymentObligation"("tenantId", "bookId", "obligationSource", "sourceKey")
    WHERE "obligationStatus" IN ('PROPOSED', 'APPROVED') AND "obligationSource" <> 'PAYROLL_DECLARATION';

-- ─── Where an amount to pay comes from ─────────────────────────────────────

CREATE OR REPLACE FUNCTION erp_payment_obligation_source_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    payee_kind text;
    part text[];
    whole bigint;
    carried bigint;
BEGIN
    IF NEW."obligationSource" NOT IN ('MANUAL', 'SALARY_INSTRUCTION', 'PAYROLL_DECLARATION') THEN
        RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_SOURCE: an amount to pay names where it comes from';
    END IF;
    SELECT p."payeeKind" INTO payee_kind FROM "ErpPayee" p
      WHERE p."id" = NEW."payeeId" AND p."tenantId" = NEW."tenantId" AND p."bookId" = NEW."bookId";

    IF NEW."obligationSource" <> 'PAYROLL_DECLARATION' AND NEW."obligationKind" = 'PAYROLL' AND payee_kind = 'TAX_AUTHORITY' THEN
        RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_SOURCE: only a declaration makes a payment to the tax authority a payroll one';
    END IF;

    IF NEW."obligationSource" = 'SALARY_INSTRUCTION' THEN
        IF NEW."obligationKind" <> 'PAYROLL' OR payee_kind IS DISTINCT FROM 'EMPLOYEE' THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_SOURCE: a salary instruction pays an employee';
        END IF;
        -- The row lock and a withdrawal wait for each other: whichever is
        -- second sees what the first did.
        PERFORM 1 FROM "ErpSalaryInstruction" i JOIN "ErpPayRun" r ON r."id" = i."runId"
          WHERE i."tenantId" = NEW."tenantId" AND i."instructionKey" = NEW."sourceKey" AND i."instructionStatus" = 'PREPARED'
            AND r."bookId" = NEW."bookId" AND r."runStatus" = 'APPROVED'
          FOR SHARE OF i;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_GONE: that salary instruction does not stand';
        END IF;
    END IF;

    IF NEW."obligationSource" = 'PAYROLL_DECLARATION' THEN
        part := string_to_array(NEW."sourceKey", ':');
        IF payee_kind IS DISTINCT FROM 'TAX_AUTHORITY' OR array_length(part, 1) IS DISTINCT FROM 4 OR part[1] <> 'decl' OR NEW."filingId" IS NOT NULL THEN
            RAISE EXCEPTION 'ERP_PAYMENT_OBLIGATION_SOURCE: a declaration''s amount is paid to the tax authority under the month it declares';
        END IF;
        PERFORM pg_advisory_xact_lock(hashtext('erp-book:' || NEW."bookId"));
        -- The newest approved declaration says the whole of what the month owes.
        SELECT l."amountMinor" INTO whole
          FROM "ErpDeclarationLiability" l
         WHERE l."tenantId" = NEW."tenantId" AND l."liability"::text = part[4]
           AND l."declarationId" = (
               SELECT d."id" FROM "ErpDeclaration" d
                WHERE d."tenantId" = NEW."tenantId" AND d."bookId" = NEW."bookId" AND d."declarationKind"::text = part[2]
                  AND d."periodLabel" = part[3] AND d."declarationStatus"::text = 'APPROVED'
                ORDER BY d."sequence" DESC LIMIT 1);
        -- A live amount carries all of itself; one no longer live, what was paid of it.
        SELECT coalesce(sum(CASE WHEN o."obligationStatus" IN ('PROPOSED', 'APPROVED') THEN o."amountMinor"::bigint
                                 ELSE (SELECT coalesce(sum(i."amountMinor"), 0) FROM "ErpPaymentInstruction" i WHERE i."obligationId" = o."id" AND i."lineState" = 'SETTLED') END), 0)
          INTO carried
          FROM "ErpPaymentObligation" o
         WHERE o."tenantId" = NEW."tenantId" AND o."bookId" = NEW."bookId" AND o."obligationSource" = 'PAYROLL_DECLARATION' AND o."sourceKey" = NEW."sourceKey";
        IF whole IS NULL OR carried + NEW."amountMinor" > whole THEN
            RAISE EXCEPTION 'ERP_DECLARATION_PAYMENT_EXCEEDS: that is more than the newest approved declaration says the month owes';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_obligation_source_guard BEFORE INSERT ON "ErpPaymentObligation"
    FOR EACH ROW EXECUTE FUNCTION erp_payment_obligation_source_guard();

-- ─── A batch on its way ────────────────────────────────────────────────────

-- Asked when a batch becomes approved and again when it is released: a month
-- whose filing is in doubt is not paid, nor a salary instruction taken back.
CREATE OR REPLACE FUNCTION erp_payment_batch_source_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ErpPaymentInstruction" i JOIN "ErpPaymentObligation" o ON o."id" = i."obligationId"
         WHERE i."batchId" = NEW."id" AND i."lineState" = 'PREPARED' AND o."obligationSource" = 'PAYROLL_DECLARATION'
           AND erp_declaration_disputed(o."tenantId", o."bookId", split_part(o."sourceKey", ':', 2), split_part(o."sourceKey", ':', 3))
    ) THEN
        RAISE EXCEPTION 'ERP_DECLARATION_DISPUTED: the filing of a month this batch pays is in doubt';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "ErpPaymentInstruction" i JOIN "ErpPaymentObligation" o ON o."id" = i."obligationId"
         WHERE i."batchId" = NEW."id" AND i."lineState" = 'PREPARED' AND o."obligationSource" = 'SALARY_INSTRUCTION'
           AND NOT EXISTS (SELECT 1 FROM "ErpSalaryInstruction" s
                            WHERE s."tenantId" = o."tenantId" AND s."instructionKey" = o."sourceKey" AND s."instructionStatus" = 'PREPARED')
    ) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_GONE: a salary this batch pays was taken back';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_batch_source_guard BEFORE UPDATE ON "ErpPaymentBatch"
    FOR EACH ROW WHEN (NEW."batchStatus" IN ('APPROVED', 'RELEASED') AND OLD."batchStatus" IS DISTINCT FROM NEW."batchStatus")
    EXECUTE FUNCTION erp_payment_batch_source_guard();

-- How a payment to the tax authority is written in a bank file is not
-- confirmed, whichever kind of batch holds it.
CREATE OR REPLACE FUNCTION erp_payment_dispatch_file_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ErpPaymentInstruction" i JOIN "ErpPayee" p ON p."id" = i."payeeId"
                WHERE i."batchId" = NEW."batchId" AND i."lineState" <> 'WITHDRAWN' AND p."payeeKind" = 'TAX_AUTHORITY') THEN
        RAISE EXCEPTION 'ERP_PAYMENT_FILE_TAX_UNCONFIRMED: a payment to the tax authority does not leave in a bank file';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_payment_dispatch_file_guard BEFORE INSERT ON "ErpPaymentDispatch"
    FOR EACH ROW WHEN (NEW."channel" = 'BANK_FILE') EXECUTE FUNCTION erp_payment_dispatch_file_guard();

-- ─── Taking a salary instruction back ──────────────────────────────────────

-- The month owes the person again once an instruction is taken back, so one
-- that is being paid, was paid, or may have been, stays.
CREATE OR REPLACE FUNCTION erp_salary_instruction_payment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "ErpPaymentObligation" o
         WHERE o."tenantId" = NEW."tenantId" AND o."obligationSource" = 'SALARY_INSTRUCTION' AND o."sourceKey" = NEW."instructionKey"
           AND (o."obligationStatus" IN ('PROPOSED', 'APPROVED')
             OR EXISTS (SELECT 1 FROM "ErpPaymentInstruction" i WHERE i."obligationId" = o."id"
                         AND i."lineState" IN ('PREPARED', 'DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'SETTLED')))
    ) THEN
        RAISE EXCEPTION 'ERP_PAYROLL_INSTRUCTION_IN_PAYMENT: a payment of this instruction stands';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER erp_salary_instruction_payment_guard BEFORE UPDATE ON "ErpSalaryInstruction"
    FOR EACH ROW WHEN (OLD."instructionStatus" = 'PREPARED' AND NEW."instructionStatus" = 'WITHDRAWN')
    EXECUTE FUNCTION erp_salary_instruction_payment_guard();
