/**
 * Read ERP's release gate for one company's books (Inflect Business P27).
 * Reads only, counts only: no name, no amount and no id leaves it. The rule is
 * `evaluateErpReleaseGate` in `src/lib/erp/release-gate.ts`.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { evaluateErpReleaseGate, type ErpReleaseGate } from '@/lib/erp/release-gate';
import { readUnsettledErpEffectsInTx } from './cutover/unsettled-effects';
import { assertErp, isErpRecordId } from './policy';

/**
 * A sale with two live invoices: ERP issued it twice, or ERP and the former
 * system both did. A later revision a person reviewed is a decided correction,
 * and an advance is its own document.
 */
const DUPLICATE_DOCUMENTS_SQL = `
SELECT count(*)::int AS "n" FROM (
  SELECT 1 FROM (
    SELECT s."sourceKind", s."sourceRef" FROM "ErpSalesDocument" d
      JOIN "ErpRoutedSource" s ON s."id" = d."routedSourceId" AND s."tenantId" = d."tenantId"
     WHERE d."tenantId" = $1 AND d."bookId" = $2 AND d."kind" = 'INVOICE' AND d."status" = 'ISSUED' AND NOT d."advance" AND s."reviewCode" IS NULL
    UNION ALL
    SELECT "sourceKind", "sourceRef" FROM "ErpRoutedSource"
     WHERE "tenantId" = $1 AND "bookId" = $2 AND "externalDocumentRef" IS NOT NULL AND "reviewCode" IS DISTINCT FROM 'VOIDED'
  ) live GROUP BY "sourceKind", "sourceRef" HAVING count(*) > 1
) twice`;

/**
 * More went out, or was matched, than was owed. Parts of one amount are fine; a
 * payment nobody answered counts, because it may have been made.
 */
const DUPLICATE_SETTLEMENTS_SQL = `
WITH paid AS (
  SELECT "openItemId", "obligationId", sum("amountMinor") AS "sent" FROM "ErpPaymentInstruction"
   WHERE "tenantId" = $1 AND "bookId" = $2 AND "lineState" IN ('DISPATCHED', 'UNKNOWN', 'ACCEPTED', 'SETTLED') GROUP BY 1, 2
), matched AS (
  SELECT "itemId", sum("amountMinor") AS "sent" FROM (
    SELECT "debitItemId" AS "itemId", "amountMinor" FROM "ErpAllocation" WHERE "tenantId" = $1 AND "bookId" = $2 AND "reversedAt" IS NULL
    UNION ALL
    SELECT "creditItemId", "amountMinor" FROM "ErpAllocation" WHERE "tenantId" = $1 AND "bookId" = $2 AND "reversedAt" IS NULL
  ) sides GROUP BY 1
), over AS (
  SELECT o."id" FROM paid p JOIN "ErpPaymentObligation" o ON o."id" = p."obligationId" AND o."tenantId" = $1 WHERE p."sent" > o."amountMinor"
  UNION
  SELECT i."id" FROM paid p JOIN "ErpOpenItem" i ON i."id" = p."openItemId" AND i."tenantId" = $1 WHERE p."sent" > abs(i."signedMinor"::bigint)
  UNION
  SELECT i."id" FROM matched m JOIN "ErpOpenItem" i ON i."id" = m."itemId" AND i."tenantId" = $1 WHERE m."sent" > abs(i."signedMinor"::bigint)
) SELECT count(*)::int AS "n" FROM over`;

/** The same content received twice. One sent again after a rejection was received once. */
const DUPLICATE_FILINGS_SQL = `
SELECT count(*)::int AS "n" FROM (
  SELECT 1 FROM (
    SELECT 'packet' AS "what", "filingId" AS "of", "packetHash" AS "hash" FROM "ErpFilingAttempt"
     WHERE "tenantId" = $1 AND "bookId" = $2 AND "attemptStatus" IN ('RECEIVED', 'ACCEPTED')
    UNION ALL
    SELECT "attemptService", COALESCE("declarationId", "certificateId"), "contentHash" FROM "ErpDeclarationAttempt"
     WHERE "tenantId" = $1 AND "bookId" = $2 AND "attemptStatus" IN ('RECEIVED', 'ACCEPTED')
    UNION ALL
    SELECT 'register', r."eventId", r."payloadHash" FROM "ErpEmploymentSubmission" r
      JOIN "ErpEmployment" e ON e."id" = r."employmentId" AND e."tenantId" = r."tenantId"
     WHERE r."tenantId" = $1 AND e."bookId" = $2 AND r."status" IN ('RECEIVED', 'AWAITING_EVIDENCE', 'ACCEPTED')
  ) received GROUP BY "what", "of", "hash" HAVING count(*) > 1
) twice`;

/**
 * Parallel months signed off, in this book or brought in as a certificate from
 * the rehearsal, and how many payrolls they compared. One month counts once.
 */
const PARALLEL_SQL = `
WITH signed AS (
  SELECT "periodCode", "certificateJson" FROM "ErpParallelRun" WHERE "tenantId" = $1 AND "bookId" = $2 AND "runStatus" = 'SIGNED_OFF'
  UNION ALL
  SELECT "periodCode", "certificateJson" FROM "ErpParallelCertificate" WHERE "tenantId" = $1 AND "bookId" = $2
) SELECT (SELECT count(DISTINCT "periodCode") FROM signed)::int AS "months",
         (SELECT count(DISTINCT s."periodCode" || ':' || (c.value->>'checkKind')) FROM signed s
            CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s."certificateJson"->'checks') = 'array' THEN s."certificateJson"->'checks' ELSE '[]'::jsonb END) c
           WHERE c.value->>'checkKind' IN ('PAYROLL', 'PAYROLL_SECOND'))::int AS "payrolls"`;

/** Drills whose newest result, one a reviewer refused aside, is a confirmed pass. */
const DRILLS_SQL = `
SELECT "drillKind" AS "kind" FROM (
  SELECT DISTINCT ON ("drillKind") "drillKind", "drillOutcome", "reviewOutcome" FROM "ErpCutoverDrill"
   WHERE "tenantId" = $1 AND "bookId" = $2 AND "reviewOutcome" IS DISTINCT FROM 'REFUSED'
   ORDER BY "drillKind", "finishedAt" DESC, "createdAt" DESC, "id" DESC
) newest WHERE "drillOutcome" = 'PASSED' AND "reviewOutcome" = 'CONFIRMED'`;

/** Months whose newest close is open again. */
const REOPENED_SQL = `
SELECT count(*)::int AS "n" FROM (
  SELECT DISTINCT ON ("periodCode") "periodCode" FROM "ErpCloseRun"
   WHERE "tenantId" = $1 AND "bookId" = $2 AND "closeStatus" = 'REOPENED'
) reopened WHERE NOT EXISTS (
  SELECT 1 FROM "ErpCloseRun" l WHERE l."tenantId" = $1 AND l."bookId" = $2 AND l."periodCode" = reopened."periodCode" AND l."closeStatus" = 'LOCKED')`;

export async function readErpReleaseGateInTx(db: PrismaTx, tenantId: string, bookId: string, now: Date): Promise<ErpReleaseGate> {
    const count = async (sql: string) => (await db.$queryRawUnsafe<{ n: number }[]>(sql, tenantId, bookId))[0]?.n ?? 0;
    const where = { tenantId, bookId };
    const cutovers = await db.erpCutover.findMany({
        where, orderBy: { cutoverNo: 'desc' }, take: 100,
        select: { cutoverStatus: true, cutoverDay: true, withCrm: true, domains: { select: { domain: true, domainState: true }, take: 10 } },
    });
    // Areas may have moved in more than one cutover; the oldest that still holds one says since when.
    const moved = cutovers.filter((c) => c.domains.some((d) => d.domainState === 'NATIVE'));
    const areas = cutovers.flatMap((c) => c.domains);
    const withCrm = (moved.length > 0 ? moved : cutovers.slice(0, 1)).some((c) => c.withCrm);
    const since = moved.at(-1)?.cutoverDay;
    const unsettled = await readUnsettledErpEffectsInTx(db, tenantId, { bookId, now });
    const [parallel] = await db.$queryRawUnsafe<{ months: number; payrolls: number }[]>(PARALLEL_SQL, tenantId, bookId);
    const drills = new Set((await db.$queryRawUnsafe<{ kind: string }[]>(DRILLS_SQL, tenantId, bookId)).map((d) => d.kind));
    return evaluateErpReleaseGate({
        withCrm,
        cutoverStatus: (moved[0] ?? cutovers[0])?.cutoverStatus ?? null,
        nativeAreas: areas.filter((a) => a.domainState === 'NATIVE').length,
        areasNotMoved: areas.filter((a) => a.domainState === 'PLANNED' || a.domainState === 'FROZEN').length,
        payrollMoved: areas.some((a) => a.domain === 'PAYROLL' && a.domainState === 'NATIVE'),
        lockedCloses: since ? await db.erpCloseRun.count({ where: { ...where, closeStatus: 'LOCKED', periodCode: { gte: dateAsDay(since).slice(0, 7) } } }) : 0,
        reopenedCloses: await count(REOPENED_SQL),
        parallelMonths: parallel?.months ?? 0,
        payrollComparisons: parallel?.payrolls ?? 0,
        openVariances: await db.erpParallelVariance.count({ where: { tenantId, varianceStatus: 'OPEN', check: { bookId, run: { runStatus: { not: 'ABANDONED' } } } } }),
        duplicateDocuments: await count(DUPLICATE_DOCUMENTS_SQL),
        duplicateSettlements: await count(DUPLICATE_SETTLEMENTS_SQL),
        duplicateFilings: await count(DUPLICATE_FILINGS_SQL),
        unsettledEffects: unsettled.effects.length,
        unsettledTruncated: unsettled.truncated,
        openRestoreHolds: await db.moduleDispatchHold.count({ where: { tenantId, releasedAt: null, module: { in: withCrm ? ['ERP', 'CRM'] : ['ERP'] } } }),
        restoreDrills: drills.has('RESTORE') ? 1 : 0,
        correctionDrills: drills.has('CORRECTION') ? 1 : 0,
        crmHandoffs: await db.erpSalesDocument.count({
            where: { ...where, kind: 'INVOICE', status: 'ISSUED', routedSource: { sourceKind: 'CRM_INVOICE_REQUEST' } },
        }),
        rollbackDrills: drills.has('ROLLBACK') ? 1 : 0,
    });
}

/** The gate of one book, for whoever reads the books. */
export async function readErpReleaseGate(ctx: RequestContext, bookId: string, now = new Date()): Promise<ErpReleaseGate> {
    await assertErp(ctx, 'view', 'ErpBook', isErpRecordId(bookId) ? bookId : '-');
    return runInTenantReadContext(ctx, async (db) => {
        const book = isErpRecordId(bookId) ? await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true } }) : null;
        if (!book) throw notFound('Book not found.');
        return readErpReleaseGateInTx(db, ctx.tenantId, book.id, now);
    });
}
