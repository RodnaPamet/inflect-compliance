-- The month close reads the bank (Inflect Business P20).
--
-- A month the bank moved money in closes only through its close, which reads
-- every transaction against the books. A function and a trigger of their own
-- stand beside erp_period_needs_close_run and erp_fiscal_period_guard, so
-- another phase can replace either without losing this rule. No table and no
-- row changes.

-- Whether the bank says something about a month: a transaction booked in it,
-- a statement line nobody decided yet, or a match or its undoing that waits
-- for approval.
CREATE OR REPLACE FUNCTION erp_period_holds_bank_items(period "ErpFiscalPeriod") RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ErpBankMovement" m
         WHERE m."tenantId" = period."tenantId" AND m."bookId" = period."bookId" AND m."duplicateOfMovementId" IS NULL
           AND m."bookingDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpBankStatementLine" l JOIN "ErpBankAccount" a ON a."tenantId" = l."tenantId" AND a."id" = l."bankAccountId"
         WHERE l."tenantId" = period."tenantId" AND a."bookId" = period."bookId" AND l."lineState" = 'REVIEW' AND l."identityDecision" IS NULL
           AND l."bookingDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpBankMatch" k
         WHERE k."tenantId" = period."tenantId" AND k."bookId" = period."bookId"
           AND ((k."matchStatus" = 'PROPOSED' AND k."entryDay" BETWEEN period."startsOn" AND period."endsOn")
             OR (k."matchStatus" = 'UNMATCH_REQUESTED' AND k."unmatchDay" BETWEEN period."startsOn" AND period."endsOn")))
$$;

CREATE OR REPLACE FUNCTION erp_fiscal_period_bank_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF erp_period_holds_bank_items(OLD) AND NOT EXISTS (
        SELECT 1 FROM "ErpCloseRun" r WHERE r."tenantId" = NEW."tenantId" AND r."periodId" = NEW."id"
           AND r."closeStatus" = 'LOCKED' AND r."lockedPeriodVersion" = NEW."version") THEN
        RAISE EXCEPTION 'ERP_PERIOD_NEEDS_CLOSE_RUN: a month the bank moved money in closes through its close';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS erp_fiscal_period_bank_guard ON "ErpFiscalPeriod";
CREATE TRIGGER erp_fiscal_period_bank_guard BEFORE UPDATE ON "ErpFiscalPeriod"
    FOR EACH ROW WHEN (OLD."status" = 'OPEN' AND NEW."status" = 'CLOSED')
    EXECUTE FUNCTION erp_fiscal_period_bank_guard();
