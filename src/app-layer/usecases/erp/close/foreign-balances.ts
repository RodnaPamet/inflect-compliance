/**
 * What a month leaves open in a foreign currency (Inflect Business P18.2):
 * receivables and payables less what was matched by its last day, and the
 * balances of bank accounts. The closing rate is applied to these; the
 * control accounts themselves are never restated.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { openForeignMinor, type FxBalance, type FxBalanceKind, type FxDifference } from '@/lib/erp/close/adjustments';
import { contentHashOf } from '@/lib/erp/vat/hash';
import type { CloseScope } from './scope';

/** Live closing entries in a month: proposing refuses one more, so every read of them is whole. */
export const CLOSE_ADJUSTMENTS_MAX = 500;

const ITEMS_MAX = 5000;
const ZERO = BigInt(0);

function tooMany(): never {
    throw new ConflictError('This month has more open foreign items than one close remeasures.', { reason: 'ERP_CLOSE_TOO_LARGE', max: ITEMS_MAX });
}

interface OpenForeignItem {
    signedMinor: string;
    spentMinor: string;
    amountMinor: string;
    lineCurrency: string;
    controlKind: 'RECEIVABLE' | 'PAYABLE';
}

export async function readForeignBalancesInTx(db: PrismaTx, scope: CloseScope): Promise<FxBalance[]> {
    const { tenantId, bookId, currency } = scope;
    // Matched and summed in the database: an item settled in full is over, and years of them never count to the limit.
    // Items and allocations are summed as one list, never joined to each other: that join took seconds, past the
    // transaction's limit, whenever the database chose to compare them row by row.
    const items = await db.$queryRaw<OpenForeignItem[]>`
        WITH matched AS MATERIALIZED (
            SELECT m."itemId", MAX(m."journalId") AS "journalId", MAX(m."lineId") AS "lineId", MAX(m."signedMinor") AS "signedMinor", SUM(m."spentMinor") AS "spentMinor"
              FROM (
                SELECT "id" AS "itemId", "journalId", "lineId", "signedMinor", 0 AS "spentMinor" FROM "ErpOpenItem"
                 WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId} AND "currency" = ${currency} AND "entryDate" <= ${scope.endDay}::date
                UNION ALL
                SELECT "debitItemId", NULL, NULL, NULL, "amountMinor" FROM "ErpAllocation"
                 WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId} AND "reversedAt" IS NULL AND "allocationDay" <= ${scope.endDay}::date
                UNION ALL
                SELECT "creditItemId", NULL, NULL, NULL, "amountMinor" FROM "ErpAllocation"
                 WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId} AND "reversedAt" IS NULL AND "allocationDay" <= ${scope.endDay}::date
              ) m
             GROUP BY m."itemId"
            HAVING ABS(MAX(m."signedMinor")) <> SUM(m."spentMinor")
        )
        SELECT i."signedMinor"::text AS "signedMinor", i."spentMinor"::text AS "spentMinor", l."amountMinor"::text AS "amountMinor",
               l."lineCurrency", a."controlKind"::text AS "controlKind"
          FROM matched i
          JOIN "ErpJournal" j ON j."id" = i."journalId" AND j."status" = 'POSTED'
          JOIN "ErpJournalLine" l ON l."id" = i."lineId" AND l."lineCurrency" <> ${currency}
          JOIN "ErpAccount" a ON a."id" = l."accountId" AND a."controlKind" IN ('RECEIVABLE', 'PAYABLE')
         ORDER BY i."itemId" LIMIT ${ITEMS_MAX + 1}`;
    if (items.length > ITEMS_MAX) tooMany();
    const totals = new Map<string, { balanceKind: FxBalanceKind; currency: string; foreign: bigint; carrying: bigint }>();
    const add = (balanceKind: FxBalanceKind, foreignCurrency: string, foreign: bigint, carrying: bigint) => {
        const key = `${balanceKind}:${foreignCurrency}`;
        const t = totals.get(key) ?? { balanceKind, currency: foreignCurrency, foreign: ZERO, carrying: ZERO };
        t.foreign += foreign;
        t.carrying += carrying;
        totals.set(key, t);
    };
    for (const item of items) {
        const signed = BigInt(item.signedMinor);
        const spent = BigInt(item.spentMinor);
        const open = signed < ZERO ? signed + spent : signed - spent;
        const foreign = signed < ZERO ? -BigInt(item.amountMinor) : BigInt(item.amountMinor);
        add(item.controlKind, item.lineCurrency, openForeignMinor(foreign, signed, open), open);
    }
    for (const debit of [true, false]) { // guardrail-allow: n+1 — the two sides of the bank lines, one grouped sum each.
        const banks = await db.erpJournalLine.groupBy({
            by: ['lineCurrency'],
            where: {
                tenantId, bookId, lineCurrency: { not: currency }, account: { controlKind: 'BANK' }, ...(debit ? { debitMinor: { gt: 0 } } : { creditMinor: { gt: 0 } }),
                journal: { bookId, status: 'POSTED', currency, entryDate: { lte: scope.endsOn } },
            },
            _sum: { amountMinor: true, debitMinor: true, creditMinor: true }, orderBy: { lineCurrency: 'asc' },
        });
        for (const b of banks) {
            const foreign = BigInt(b._sum.amountMinor ?? 0);
            add('BANK', b.lineCurrency, debit ? foreign : -foreign, BigInt(b._sum.debitMinor ?? 0) - BigInt(b._sum.creditMinor ?? 0));
        }
    }
    return [...totals.values()].filter((t) => t.foreign !== ZERO || t.carrying !== ZERO)
        .sort((a, b) => (`${a.balanceKind}:${a.currency}` < `${b.balanceKind}:${b.currency}` ? -1 : 1))
        .map((t) => ({ balanceKind: t.balanceKind, currency: t.currency, foreignMinor: t.foreign.toString(), carryingMinor: t.carrying.toString() }));
}

/** The journals of these a person took back by hand with a posted reversal. */
async function undoneByHandInTx(db: PrismaTx, tenantId: string, bookId: string, journalIds: readonly string[]): Promise<Set<string>> {
    const rows = await db.erpJournal.findMany({
        where: { tenantId, bookId, status: 'POSTED', reversesJournalId: { in: [...journalIds] } }, select: { reversesJournalId: true }, take: journalIds.length,
    });
    return new Set(rows.map((r) => r.reversesJournalId as string));
}

/** What the month's posted remeasurements covered, newest first. */
export interface PostedRemeasurement {
    readonly adjustmentNo: number;
    readonly balancesHash: string;
    readonly differences: readonly FxDifference[];
}

export interface RemeasurementContent {
    readonly balances: readonly FxBalance[];
    readonly differences: readonly FxDifference[];
}

export async function postedRemeasurementsInTx(db: PrismaTx, scope: Pick<CloseScope, 'tenantId' | 'bookId' | 'periodCode'>): Promise<PostedRemeasurement[]> {
    const rows = await db.erpCloseAdjustment.findMany({
        where: { tenantId: scope.tenantId, bookId: scope.bookId, periodCode: scope.periodCode, adjustmentKind: 'FX_REMEASUREMENT', adjustmentStatus: 'POSTED' },
        orderBy: { adjustmentNo: 'desc' }, select: { adjustmentNo: true, contentJson: true, journalId: true }, take: CLOSE_ADJUSTMENTS_MAX,
    });
    const undone = await undoneByHandInTx(db, scope.tenantId, scope.bookId, rows.flatMap((r) => (r.journalId ? [r.journalId] : [])));
    return rows.filter((r) => !r.journalId || !undone.has(r.journalId)).map((r) => {
        const content = r.contentJson as unknown as { remeasurement: RemeasurementContent };
        return { adjustmentNo: r.adjustmentNo, balancesHash: contentHashOf(content.remeasurement.balances), differences: content.remeasurement.differences };
    });
}
