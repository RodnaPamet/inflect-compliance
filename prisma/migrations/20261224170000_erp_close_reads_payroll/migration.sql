-- The monthly close reads the payroll runs (Inflect Business P23). Everything
-- the function covered before is kept as it was; two questions about pay runs
-- join it.

-- Whether a month can close only through a close run: it holds a posting or a
-- draft, it ends a year that holds a posting, a document or a source of the
-- month still waits, a closing entry still has to be reversed in it, the
-- asset register still owes it a decision or a charge, a pay run accrued in it
-- is undecided or approved without a posted journal, an outside balance was
-- stated for it, or a close was started for it. What the application reads
-- beyond this (a VAT return, a balance nobody confirmed, a payroll nobody ran)
-- it asks first.
CREATE OR REPLACE FUNCTION erp_period_needs_close_run(period "ErpFiscalPeriod") RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "ErpJournal" j
         WHERE j."tenantId" = period."tenantId" AND j."bookId" = period."bookId" AND j."status" = 'POSTED' AND j."entryDate" <= period."endsOn"
           AND j."entryDate" >= CASE WHEN period."periodCode" LIKE '%-12' THEN date_trunc('year', period."startsOn"::timestamp)::date ELSE period."startsOn" END)
        OR EXISTS (
        SELECT 1 FROM "ErpJournal" j
         WHERE j."tenantId" = period."tenantId" AND j."bookId" = period."bookId" AND j."status" = 'DRAFT' AND j."periodId" = period."id")
        OR EXISTS (
        SELECT 1 FROM "ErpSupplierBill" b
         WHERE b."tenantId" = period."tenantId" AND b."bookId" = period."bookId" AND b."status" IN ('CAPTURED','APPROVED') AND b."journalId" IS NULL
           AND b."documentDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpSalesDocument" d
         WHERE d."tenantId" = period."tenantId" AND d."bookId" = period."bookId" AND d."status" IN ('ISSUED','HELD') AND d."journalId" IS NULL
           AND d."taxPointDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpRoutedSource" s
         WHERE s."tenantId" = period."tenantId" AND s."bookId" = period."bookId" AND s."status" = 'HELD_FOR_REVIEW'
           AND s."documentDay" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpCloseAdjustment" a
         WHERE a."tenantId" = period."tenantId" AND a."bookId" = period."bookId" AND a."adjustmentStatus" = 'POSTED' AND a."reversalJournalId" IS NULL
           AND a."reversesOn" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "FixedAsset" f
         WHERE f."tenantId" = period."tenantId" AND f."bookId" = period."bookId" AND f."assetStatus" = 'PENDING_APPROVAL' AND f."acquiredOn" <= period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "FixedAssetEvent" e
         WHERE e."tenantId" = period."tenantId" AND e."bookId" = period."bookId" AND e."eventStatus" = 'PROPOSED' AND e."effectiveOn" <= period."endsOn")
        OR EXISTS (
        SELECT 1 FROM "ErpDepreciationRun" d
         WHERE d."tenantId" = period."tenantId" AND d."bookId" = period."bookId" AND d."runStatus" = 'PREPARED' AND d."periodCode" <= period."periodCode")
        OR EXISTS (
        -- A component whose latest schedule still has something to write off and that no posted charge of this month or later caught up with.
        SELECT 1 FROM "FixedAsset" f JOIN "FixedAssetSchedule" s ON s."tenantId" = f."tenantId" AND s."assetId" = f."id"
         WHERE f."tenantId" = period."tenantId" AND f."bookId" = period."bookId" AND f."assetStatus" = 'ACTIVE' AND s."firstPeriod" <= period."periodCode"
           AND NOT EXISTS (SELECT 1 FROM "FixedAssetSchedule" n WHERE n."tenantId" = s."tenantId" AND n."componentId" = s."componentId"
                              AND n."schedulePurpose" = s."schedulePurpose" AND n."revision" > s."revision" AND n."firstPeriod" <= period."periodCode")
           AND NOT EXISTS (SELECT 1 FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" d ON d."tenantId" = l."tenantId" AND d."id" = l."runId"
                            WHERE l."tenantId" = s."tenantId" AND l."componentId" = s."componentId" AND l."schedulePurpose" = s."schedulePurpose"
                              AND l."periodCode" >= period."periodCode" AND d."runStatus" = 'POSTED')
           AND s."depreciableMinor" + s."priorDepreciatedMinor" > COALESCE((
                SELECT o."priorDepreciatedMinor" FROM "FixedAssetSchedule" o WHERE o."tenantId" = s."tenantId" AND o."componentId" = s."componentId"
                   AND o."schedulePurpose" = s."schedulePurpose" AND o."revision" = 1), 0) + COALESCE((
                SELECT SUM(l."amountMinor") FROM "ErpDepreciationLine" l JOIN "ErpDepreciationRun" d ON d."tenantId" = l."tenantId" AND d."id" = l."runId"
                 WHERE l."tenantId" = s."tenantId" AND l."componentId" = s."componentId" AND l."schedulePurpose" = s."schedulePurpose" AND d."runStatus" = 'POSTED'), 0))
        OR EXISTS (
        SELECT 1 FROM "ErpPayRun" r
         WHERE r."tenantId" = period."tenantId" AND r."bookId" = period."bookId" AND r."runStatus" IN ('PREPARED','SUBMITTED')
           AND r."accrualOn" BETWEEN period."startsOn" AND period."endsOn")
        OR EXISTS (
        -- An approved run that owes a journal and has none posted; a correction that changes nothing owes none.
        SELECT 1 FROM "ErpPayRun" r
         WHERE r."tenantId" = period."tenantId" AND r."bookId" = period."bookId" AND r."runStatus" = 'APPROVED' AND r."postedAt" IS NULL
           AND r."accrualOn" BETWEEN period."startsOn" AND period."endsOn"
           AND EXISTS (SELECT 1 FROM "ErpPayrollObligation" o WHERE o."tenantId" = r."tenantId" AND o."runId" = r."id" AND (o."employerMinor" <> 0 OR o."employeeMinor" <> 0))
           AND NOT EXISTS (SELECT 1 FROM "ErpSourceEvent" e JOIN "ErpJournal" j ON j."tenantId" = e."tenantId" AND j."id" = e."journalId"
                            WHERE e."tenantId" = r."tenantId" AND e."bookId" = r."bookId" AND e."documentType" = 'PAY_RUN' AND e."sourceId" = r."id"
                              AND j."status" = 'POSTED'))
        OR EXISTS (
        SELECT 1 FROM "ErpCloseImport" i
         WHERE i."tenantId" = period."tenantId" AND i."bookId" = period."bookId" AND i."periodCode" = period."periodCode" AND i."importStatus" IN ('PENDING_REVIEW','APPROVED'))
        OR EXISTS (
        SELECT 1 FROM "ErpCloseRun" r
         WHERE r."tenantId" = period."tenantId" AND r."bookId" = period."bookId" AND r."periodId" = period."id" AND r."closeStatus" IN ('OPEN','PROVISIONAL'))
$$;
