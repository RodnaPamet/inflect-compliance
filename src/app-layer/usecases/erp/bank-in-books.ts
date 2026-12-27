/**
 * What the books hold of each bank transaction on a day (Inflect Business
 * P20). The reconciliation and the month close both read it here, so one
 * transaction never counts as booked in the one and open in the other.
 *
 * @module app-layer/usecases/erp/bank-in-books
 */

/**
 * Every transaction of an account up to a day, with what the books had taken
 * of it on that day. $1 is the workspace, $2 the bank account and $3 the day.
 */
export const BANK_MOVEMENTS_IN_BOOKS = `
    SELECT m."id", m."bookingDay", m."signedMinor",
           coalesce(sum(mm."takenMinor") FILTER (WHERE k."journalId" IS NOT NULL AND k."entryDay" <= $3::date), 0)
         - coalesce(sum(mm."takenMinor") FILTER (WHERE k."matchStatus" = 'UNMATCHED' AND k."unmatchDay" <= $3::date), 0) AS "inBooks",
           bool_or(k."journalId" IS NOT NULL AND k."matchStatus" <> 'UNMATCHED' AND k."entryDay" > $3::date) AS "postedLater"
      FROM "ErpBankMovement" m
      LEFT JOIN "ErpBankMatchMovement" mm ON mm."movementId" = m."id" AND mm."tenantId" = m."tenantId"
      LEFT JOIN "ErpBankMatch" k ON k."id" = mm."matchId"
     WHERE m."tenantId" = $1 AND m."bankAccountId" = $2 AND m."bookingDay" <= $3::date AND m."duplicateOfMovementId" IS NULL
     GROUP BY m."id"`;
