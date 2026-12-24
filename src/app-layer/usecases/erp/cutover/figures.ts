/**
 * The figures of a book as they stand (Inflect Business P27.3): what a freeze
 * keeps and an activation compares. Counts, numbers and totals only. Payroll is
 * counted and hashed under a key, never summed, because the figures are shown to
 * people who may not read pay. Totals are text: a sum can pass what JSON holds.
 */
import type { PrismaTx } from '@/lib/db-context';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { startOfLocalDay } from '@/lib/tasks/deadline';
import { dateAsDay } from '@/lib/erp/books';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import type { ErpFigures } from '@/lib/erp/cutover/plan';
import { ERP_RESTORE_MANIFEST_MAX, type ErpLostEffectKind } from '@/lib/erp/restore-hold';

const PAYROLL_SERVICES = ['SOCIAL_INSURANCE_DECLARATION', 'EMPLOYMENT_REGISTER'] as const;

/** Every section, read by the database. The caller holds the book's lock. */
export async function readErpFiguresInTx(db: PrismaTx, tenantId: string, bookId: string, cutoverDay: string): Promise<ErpFigures> {
    const rows = <T>(sql: string, ...more: unknown[]) => db.$queryRawUnsafe<T[]>(sql, tenantId, bookId, ...more);
    const one = async <T>(sql: string, ...more: unknown[]) => (await rows<T>(sql, ...more))[0];

    const series = await rows(
        `SELECT COALESCE("seriesPrefix", '') AS "prefix", max("number")::float8 AS "last", count(*)::int AS "count",
                (count(*) FILTER (WHERE "status" = 'VOIDED'))::int AS "voided"
           FROM "ErpSalesDocument" WHERE "tenantId" = $1 AND "bookId" = $2 AND "number" IS NOT NULL GROUP BY 1 ORDER BY 1`);
    const floors = await db.erpNumberFloor.findMany({
        where: { tenantId, bookId }, select: { floorCause: true, causeId: true, floorNumber: true }, orderBy: { id: 'asc' }, take: 200,
    });
    const batches = await one(
        `SELECT count(*)::int AS "released", max("batchNumber") AS "last" FROM "ErpPaymentBatch"
          WHERE "tenantId" = $1 AND "bookId" = $2 AND "releasedAt" IS NOT NULL`);
    const vouchers = await one(
        `SELECT count(*)::int AS "approved", max("voucherNumber") AS "last" FROM "ErpCashVoucher"
          WHERE "tenantId" = $1 AND "bookId" = $2 AND "voucherStatus" = 'APPROVED'`);
    const handedOff = await one(
        `SELECT count(*)::int AS "count" FROM "ErpFilingObligation"
          WHERE "tenantId" = $1 AND "bookId" = $2 AND "handedOffAt" IS NOT NULL AND "service"::text <> ALL ($3::text[])`, [...PAYROLL_SERVICES]);
    const attempts = await one(`SELECT count(*)::int AS "count" FROM "ErpFilingAttempt" WHERE "tenantId" = $1 AND "bookId" = $2`);
    const publications = await one(`SELECT count(*)::int AS "count" FROM "ErpPublicationPackage" WHERE "tenantId" = $1 AND "bookId" = $2`);
    const dispatches = await one(
        `SELECT count(*)::int AS "count", max(m."movementNumber") AS "last" FROM "ErpStockMovement" m
          WHERE m."tenantId" = $1 AND m."kind"::text = 'DISPATCH'
            AND m."warehouseId" IN (SELECT w."warehouseId" FROM "ErpWarehouseBook" w WHERE w."tenantId" = $1 AND w."bookId" = $2)`);

    const sources = await rows(
        `SELECT "sourceSystem" AS "system", count(*)::int AS "count", (array_agg("eventId" ORDER BY "createdAt" DESC, "id" DESC))[1] AS "last"
           FROM "ErpSourceEvent" WHERE "tenantId" = $1 AND "bookId" = $2 GROUP BY 1 ORDER BY 1`);
    const routed = await rows(
        `SELECT "sourceKind"::text AS "kind", count(*)::int AS "count", (array_agg("eventId" ORDER BY "createdAt" DESC, "id" DESC))[1] AS "last"
           FROM "ErpRoutedSource" WHERE "tenantId" = $1 AND "bookId" = $2 GROUP BY 1 ORDER BY 1`);
    const openTotals = await rows(
        `WITH sides AS (
             SELECT a."controlKind"::text AS "kind", i."currency", COALESCE(sum(i."signedMinor") FILTER (WHERE i."signedMinor" > 0), 0) AS "debit",
                    COALESCE(-sum(i."signedMinor") FILTER (WHERE i."signedMinor" < 0), 0) AS "credit"
               FROM "ErpOpenItem" i JOIN "ErpAccount" a ON a."id" = i."accountId" AND a."tenantId" = i."tenantId"
              WHERE i."tenantId" = $1 AND i."bookId" = $2 AND a."controlKind"::text IN ('RECEIVABLE', 'PAYABLE') GROUP BY 1, 2),
         matched AS (
             SELECT a."controlKind"::text AS "kind", l."currency", sum(l."amountMinor") AS "amount"
               FROM "ErpAllocation" l JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."tenantId" = l."tenantId"
              WHERE l."tenantId" = $1 AND l."bookId" = $2 AND l."reversedAt" IS NULL GROUP BY 1, 2)
         SELECT s."kind", s."currency",
                (CASE WHEN s."kind" = 'RECEIVABLE' THEN s."debit" ELSE s."credit" END - COALESCE(m."amount", 0))::text AS "openMinor",
                (CASE WHEN s."kind" = 'RECEIVABLE' THEN s."credit" ELSE s."debit" END - COALESCE(m."amount", 0))::text AS "unallocatedMinor"
           FROM sides s LEFT JOIN matched m ON m."kind" = s."kind" AND m."currency" = s."currency" ORDER BY 1, 2`);
    const onHand = await one(
        `SELECT count(*)::int AS "rows", COALESCE(sum("onHand"), 0)::text AS "onHand", COALESCE(sum("reserved"), 0)::text AS "reserved" FROM "ErpStockBalance"
          WHERE "tenantId" = $1 AND "warehouseId" IN (SELECT w."warehouseId" FROM "ErpWarehouseBook" w WHERE w."tenantId" = $1 AND w."bookId" = $2)`);
    const value = await one(
        `SELECT COALESCE(sum("quantity"), 0)::text AS "quantity", COALESCE(sum("valueMinor"), 0)::text AS "valueMinor",
                COALESCE(sum("writtenDownMinor"), 0)::text AS "writtenDownMinor" FROM "ErpValuePool" WHERE "tenantId" = $1 AND "bookId" = $2`);
    const tax = await rows(
        `SELECT a."code", (sum(l."debitMinor") - sum(l."creditMinor"))::text AS "balanceMinor"
           FROM "ErpJournalLine" l
           JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."tenantId" = l."tenantId" AND j."status" = 'POSTED'
           JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."tenantId" = l."tenantId"
          WHERE l."tenantId" = $1 AND l."bookId" = $2 AND a."controlKind"::text = 'VAT' GROUP BY 1 ORDER BY 1`);
    const ledger = await one(
        `SELECT count(*)::int AS "posted", max("number") AS "last" FROM "ErpJournal" WHERE "tenantId" = $1 AND "bookId" = $2 AND "status" = 'POSTED'`);

    return {
        numbering: { series, floors },
        payments: { batches, vouchers },
        filings: { handedOff, attempts, publications },
        payroll: await readPayrollCountsInTx(db, tenantId, bookId, cutoverDay.slice(0, 4)),
        dispatches,
        sources: { posted: sources, routed },
        openItems: openTotals,
        stock: { onHand, value },
        tax,
        ledger,
    };
}

/** Payroll of the cutover's year: how many approved runs and brought-over months, and one keyed hash over their own hashes. */
async function readPayrollCountsInTx(db: PrismaTx, tenantId: string, bookId: string, year: string) {
    const [runs] = await db.$queryRawUnsafe<{ count: number; last: string | null; digest: string | null }[]>(
        `SELECT count(*)::int AS "count", max("periodCode") AS "last",
                md5(string_agg("periodCode" || ':' || "runNumber" || ':' || "sequence" || ':' || "resultsHash", ',' ORDER BY "periodCode", "runNumber", "sequence", "id")) AS "digest"
           FROM "ErpPayRun" WHERE "tenantId" = $1 AND "bookId" = $2 AND "runStatus" = 'APPROVED' AND "periodCode" LIKE $3 || '-%'`, tenantId, bookId, year);
    const [history] = await db.$queryRawUnsafe<{ count: number; digest: string | null }[]>(
        `SELECT count(*)::int AS "count", md5(string_agg("employmentId" || ':' || "periodCode" || ':' || "figuresHash", ',' ORDER BY "employmentId", "periodCode")) AS "digest"
           FROM "ErpPayrollHistoryMonth" WHERE "tenantId" = $1 AND "bookId" = $2 AND "periodCode" LIKE $3 || '-%'`, tenantId, bookId, year);
    const [told] = await db.$queryRawUnsafe<{ attempts: number; register: number }[]>(
        `SELECT (SELECT count(*) FROM "ErpDeclarationAttempt" WHERE "tenantId" = $1 AND "bookId" = $2)::int AS "attempts",
                (SELECT count(*) FROM "ErpEmploymentSubmission" s JOIN "ErpEmployment" e ON e."id" = s."employmentId" AND e."tenantId" = s."tenantId"
                  WHERE s."tenantId" = $1 AND e."bookId" = $2 AND s."handedOffAt" IS NOT NULL)::int AS "register"`, tenantId, bookId);
    return {
        year, runs: runs.count, lastPeriod: runs.last, historyMonths: history.count, declarationAttempts: told.attempts, registerRecords: told.register,
        digest: keyedChangeDigest('erp-cutover-payroll', `${tenantId}:${bookId}:${runs.digest ?? '-'}:${history.digest ?? '-'}`),
    };
}

export interface LiveEffect {
    readonly kind: string;
    readonly at: Date;
}

/**
 * The first thing ERP did in the area since it started there, seen by somebody
 * outside: a document, a payment, a filing, an approved payroll, goods that left.
 * Work kept inside ERP, and an availability answer to CRM, is not one. An
 * approved return is one: its file is downloaded and filed at the portal, and
 * the hand-off is recorded later. So is what a restore lost, unless somebody
 * confirmed it never happened: the records here no longer show it.
 */
export async function readFirstLiveEffectInTx(
    db: PrismaTx, tenantId: string, book: { readonly id: string; readonly timeZone: string }, area: ErpArea, nativeFrom: string,
): Promise<LiveEffect | null> {
    const gte = startOfLocalDay(nativeFrom, book.timeZone);
    const where = { tenantId, bookId: book.id };
    const found: LiveEffect[] = [];
    const add = (kind: string, at: Date | null | undefined) => { if (at) found.push({ kind, at }); };
    if (area === 'SALES') {
        add('SALES_DOCUMENT', (await db.erpSalesDocument.findFirst({ where: { ...where, issuedAt: { gte } }, orderBy: { issuedAt: 'asc' }, select: { issuedAt: true } }))?.issuedAt);
    } else if (area === 'PAYMENTS') {
        add('PAYMENT_BATCH', (await db.erpPaymentBatch.findFirst({ where: { ...where, releasedAt: { gte } }, orderBy: { releasedAt: 'asc' }, select: { releasedAt: true } }))?.releasedAt);
        add('CASH_VOUCHER', (await db.erpCashVoucher.findFirst({
            where: { ...where, voucherStatus: 'APPROVED', decidedAt: { gte } }, orderBy: { decidedAt: 'asc' }, select: { decidedAt: true },
        }))?.decidedAt);
    } else if (area === 'FILINGS') {
        add('FILING', (await db.erpFilingObligation.findFirst({
            where: { ...where, service: { notIn: [...PAYROLL_SERVICES] }, handedOffAt: { gte } }, orderBy: { handedOffAt: 'asc' }, select: { handedOffAt: true },
        }))?.handedOffAt);
        add('FILING_ATTEMPT', (await db.erpFilingAttempt.findFirst({ where: { ...where, createdAt: { gte } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }))?.createdAt);
        add('PUBLICATION', (await db.erpPublicationPackage.findFirst({ where: { ...where, createdAt: { gte } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }))?.createdAt);
        add('TAX_PACKAGE', (await db.erpTaxPackage.findFirst({ where: { ...where, approvedAt: { gte } }, orderBy: { approvedAt: 'asc' }, select: { approvedAt: true } }))?.approvedAt);
        add('FILING_PACKET', (await db.erpFilingPacket.findFirst({ where: { ...where, approvedAt: { gte } }, orderBy: { approvedAt: 'asc' }, select: { approvedAt: true } }))?.approvedAt);
    } else if (area === 'PAYROLL') {
        add('PAY_RUN', (await db.erpPayRun.findFirst({
            where: { ...where, runStatus: 'APPROVED', decidedAt: { gte } }, orderBy: { decidedAt: 'asc' }, select: { decidedAt: true },
        }))?.decidedAt);
        // Social insurance handed off from the filing list is the payroll's, so FILINGS above leaves it out.
        add('FILING', (await db.erpFilingObligation.findFirst({
            where: { ...where, service: { in: [...PAYROLL_SERVICES] }, handedOffAt: { gte } }, orderBy: { handedOffAt: 'asc' }, select: { handedOffAt: true },
        }))?.handedOffAt);
        add('DECLARATION', (await db.erpDeclarationAttempt.findFirst({ where: { ...where, createdAt: { gte } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }))?.createdAt);
        add('REGISTER_RECORD', (await db.erpEmploymentSubmission.findFirst({
            where: { tenantId, employment: { bookId: book.id }, handedOffAt: { gte } }, orderBy: { handedOffAt: 'asc' }, select: { handedOffAt: true },
        }))?.handedOffAt);
    } else {
        const houses = await db.erpWarehouseBook.findMany({ where, select: { warehouseId: true }, orderBy: { id: 'asc' }, take: 500 });
        const left = await db.erpStockMovement.findFirst({
            where: { tenantId, warehouseId: { in: houses.map((h) => h.warehouseId) }, kind: { in: ['DISPATCH', 'SUPPLIER_RETURN'] }, recordedAt: { gte } },
            orderBy: { recordedAt: 'asc' }, select: { kind: true, recordedAt: true },
        });
        add(`STOCK_${left?.kind}`, left?.recordedAt);
    }
    const lost = await readLostEffectOfAreaInTx(db, where, area);
    if (lost) add('LOST_IN_RESTORE', startOfLocalDay(dateAsDay(lost.happenedOn), book.timeZone));
    return found.sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null;
}

const LOST_KINDS: Readonly<Record<ErpArea, readonly ErpLostEffectKind[]>> = {
    SALES: ['SALES_DOCUMENT'], PAYMENTS: ['PAYMENT_BATCH'], FILINGS: ['FILING'], PAYROLL: ['DECLARATION', 'REGISTER_RECORD', 'FILING'], STOCK: [],
};

/**
 * The first effect of the area a restore lost, settled or not, unless it was
 * confirmed never to have happened. Whose filing it was, the tax's or the
 * payroll's, its obligation says; without the obligation it counts for both.
 */
async function readLostEffectOfAreaInTx(db: PrismaTx, where: { tenantId: string; bookId: string }, area: ErpArea): Promise<{ happenedOn: Date } | null> {
    if (LOST_KINDS[area].length === 0) return null;
    const lost = await db.erpLostEffect.findMany({
        where: { ...where, effectKind: { in: [...LOST_KINDS[area]] }, OR: [{ settledCode: null }, { settledCode: { not: 'CONFIRMED_ABSENT' } }] },
        orderBy: [{ happenedOn: 'asc' }, { id: 'asc' }], select: { effectKind: true, sourceReference: true, happenedOn: true }, take: ERP_RESTORE_MANIFEST_MAX,
    });
    const sources = lost.filter((e) => e.effectKind === 'FILING').map((e) => e.sourceReference ?? '');
    const services = new Map(sources.length === 0 ? [] : (await db.erpFilingObligation.findMany({
        where: { ...where, id: { in: sources } }, select: { id: true, service: true }, take: ERP_RESTORE_MANIFEST_MAX,
    })).map((o) => [o.id, (PAYROLL_SERVICES as readonly string[]).includes(o.service) ? 'PAYROLL' : 'FILINGS'] as const));
    return lost.find((e) => e.effectKind !== 'FILING' || (services.get(e.sourceReference ?? '') ?? area) === area) ?? null;
}
