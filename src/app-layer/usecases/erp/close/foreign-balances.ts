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

const ITEMS_MAX = 5000;
const ZERO = BigInt(0);

function tooMany(): never {
    throw new ConflictError('This month has more open foreign items than one close remeasures.', { reason: 'ERP_CLOSE_TOO_LARGE', max: ITEMS_MAX });
}

export async function readForeignBalancesInTx(db: PrismaTx, scope: CloseScope): Promise<FxBalance[]> {
    const { tenantId, bookId, currency } = scope;
    const items = await db.erpOpenItem.findMany({
        where: {
            tenantId, bookId, currency, entryDate: { lte: scope.endsOn }, journal: { status: 'POSTED' },
            line: { lineCurrency: { not: currency }, account: { controlKind: { in: ['RECEIVABLE', 'PAYABLE'] } } },
        },
        select: { id: true, signedMinor: true, line: { select: { amountMinor: true, lineCurrency: true, account: { select: { controlKind: true } } } } },
        orderBy: { id: 'asc' }, take: ITEMS_MAX + 1,
    });
    if (items.length > ITEMS_MAX) tooMany();
    const ids = items.map((i) => i.id);
    const matched = await db.erpAllocation.findMany({
        where: { tenantId, bookId, reversedAt: null, allocationDay: { lte: scope.endsOn }, OR: [{ debitItemId: { in: ids } }, { creditItemId: { in: ids } }] },
        select: { debitItemId: true, creditItemId: true, amountMinor: true }, orderBy: { id: 'asc' }, take: ITEMS_MAX + 1,
    });
    if (matched.length > ITEMS_MAX) tooMany();
    const used = new Map<string, bigint>();
    for (const m of matched) {
        for (const id of [m.debitItemId, m.creditItemId]) used.set(id, (used.get(id) ?? ZERO) + BigInt(m.amountMinor));
    }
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
        const spent = used.get(item.id) ?? ZERO;
        const open = signed < ZERO ? signed + spent : signed - spent;
        const foreign = signed < ZERO ? -BigInt(item.line.amountMinor) : BigInt(item.line.amountMinor);
        add(item.line.account.controlKind as FxBalanceKind, item.line.lineCurrency, openForeignMinor(foreign, signed, open), open);
    }
    for (const debit of [true, false]) { // guardrail-allow: n+1 — the two sides of the bank lines, one grouped sum each.
        const banks = await db.erpJournalLine.groupBy({
            by: ['lineCurrency'],
            where: {
                tenantId, bookId, lineCurrency: { not: currency }, account: { controlKind: 'BANK' }, ...(debit ? { debitMinor: { gt: 0 } } : { creditMinor: { gt: 0 } }),
                journal: { status: 'POSTED', currency, entryDate: { lte: scope.endsOn } },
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

/** The posted reversals people made of these journals by hand, by the journal they reverse. */
export async function handReversalsInTx(db: PrismaTx, tenantId: string, bookId: string, journalIds: readonly string[]): Promise<Map<string, { id: string; status: string }>> {
    const rows = await db.erpJournal.findMany({
        where: { tenantId, bookId, status: 'POSTED', reversesJournalId: { in: [...journalIds] } }, select: { id: true, status: true, reversesJournalId: true }, take: journalIds.length,
    });
    return new Map(rows.map((r) => [r.reversesJournalId as string, { id: r.id, status: r.status }]));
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
        orderBy: { adjustmentNo: 'desc' }, select: { adjustmentNo: true, contentJson: true, journalId: true }, take: 200,
    });
    const undone = await handReversalsInTx(db, scope.tenantId, scope.bookId, rows.flatMap((r) => (r.journalId ? [r.journalId] : [])));
    return rows.filter((r) => !r.journalId || !undone.has(r.journalId)).map((r) => {
        const content = r.contentJson as unknown as { remeasurement: RemeasurementContent };
        return { adjustmentNo: r.adjustmentNo, balancesHash: contentHashOf(content.remeasurement.balances), differences: content.remeasurement.differences };
    });
}
