/**
 * Stock value to the ledger (Inflect Business P26.1): the value entries of
 * one day, summed by account, posted as one journal.
 *
 * A batch is written with its entries before its journal is asked for, and
 * the journal's event id names the batch, so a run that stopped in between
 * finishes the same batch and never posts it twice.
 *
 * @module usecases/erp/costing/batches
 */
import { z } from 'zod';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_MAX_MINOR, minorAsText } from '@/lib/erp/ledger';
import { ERP_STOCK_COST_SOURCE, stockCostEventId } from '@/lib/erp/costing/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { postErpSourceEvent } from '../journals';
import { asJson } from '../tax-support';
import { storedAs } from './stored-reads';
import { audit, COSTING_CURRENCY, lockCostingBook, runCostingTx } from './support';

export const BATCH_ENTRIES_MAX = 2000;

/** What a batch books on one account. A debit is above zero. */
const accountTotalSchema = z.strictObject({ accountCode: z.string(), amountMinor: z.number().int() });
export type AccountTotal = z.infer<typeof accountTotalSchema>;

/** A stored batch's sums. */
export const accountTotalsOf = (totalsJson: unknown): AccountTotal[] => storedAs(z.array(accountTotalSchema), totalsJson);

/** Whether a journal of these sums stays within what the ledger takes. */
function fits(totals: ReadonlyMap<string, number>): boolean {
    let debit = 0;
    let credit = 0;
    for (const v of totals.values()) {
        if (v > 0) debit += v;
        else credit -= v;
    }
    return debit <= ERP_MAX_MINOR && credit <= ERP_MAX_MINOR;
}

/** Take the earliest day's entries that are in no batch yet. False when there are none. */
export async function openNextBatch(ctx: RequestContext, bookId: string): Promise<boolean> {
    return runCostingTx(ctx, async (db) => {
        await lockCostingBook(db, ctx, bookId);
        const tenantId = ctx.tenantId;
        const earliest = await db.erpValueEntry.findFirst({ where: { tenantId, bookId, batchId: null }, orderBy: [{ entryDay: 'asc' }, { entryNo: 'asc' }], select: { entryDay: true } });
        if (!earliest) return false;
        const entries = await db.erpValueEntry.findMany({
            where: { tenantId, bookId, batchId: null, entryDay: earliest.entryDay }, orderBy: { entryNo: 'asc' }, take: BATCH_ENTRIES_MAX,
            select: { id: true, entryNo: true, lines: { select: { accountCode: true, amountMinor: true } } },
        });
        let totals = new Map<string, number>();
        const taken: typeof entries = [];
        for (const e of entries) {
            const next = new Map(totals);
            for (const l of e.lines) next.set(l.accountCode, (next.get(l.accountCode) ?? 0) + l.amountMinor);
            if (taken.length > 0 && !fits(next)) break;
            totals = next;
            taken.push(e);
        }
        const sums: AccountTotal[] = [...totals].filter(([, amountMinor]) => amountMinor !== 0).map(([accountCode, amountMinor]) => ({ accountCode, amountMinor }))
            .sort((a, b) => (a.accountCode < b.accountCode ? -1 : 1));
        const state = await db.erpCostingState.findFirstOrThrow({ where: { tenantId, bookId }, select: { lastBatchNo: true } });
        const fromEntryNo = taken[0].entryNo;
        const toEntryNo = taken[taken.length - 1].entryNo;
        const batch = await db.erpValueBatch.create({
            data: {
                tenantId, bookId, batchNo: state.lastBatchNo + 1, entryDay: earliest.entryDay, entryCount: taken.length, fromEntryNo, toEntryNo, totalsJson: asJson(sums),
                contentHash: contentHashOf({ bookId, day: dateAsDay(earliest.entryDay), entries: taken.map((e) => e.entryNo), totals: sums }), startedByUserId: ctx.userId,
            },
            select: { id: true },
        });
        await db.$executeRawUnsafe(
            `UPDATE "ErpValueEntry" SET "batchId" = $3 WHERE "tenantId" = $1 AND "bookId" = $2 AND "batchId" IS NULL AND "entryDay" = $4::date AND "entryNo" BETWEEN $5 AND $6`,
            tenantId, bookId, batch.id, dateAsDay(earliest.entryDay), fromEntryNo, toEntryNo,
        );
        return true;
    });
}

export type BatchOutcome = { state: 'NONE' } | { state: 'POSTED' } | { state: 'WAITING'; journalId: string | null };

/** Post the batch that is open, if there is one. */
export async function finishOpenBatch(ctx: RequestContext, bookId: string): Promise<BatchOutcome> {
    const open = await runCostingTx(ctx, async (db) => {
        await lockCostingBook(db, ctx, bookId);
        const batch = await db.erpValueBatch.findFirst({
            where: { tenantId: ctx.tenantId, bookId, batchStatus: 'PREPARED' }, orderBy: { batchNo: 'asc' }, select: { id: true, batchNo: true, entryDay: true, totalsJson: true, attempt: true },
        });
        if (!batch) return null;
        const totals = accountTotalsOf(batch.totalsJson);
        if (totals.length === 0) {
            await stamp(db, ctx, bookId, { ...batch, journalId: null });
            return { batch, totals, done: 'POSTED' as const, journalId: null };
        }
        const journal = await journalOf(db, ctx.tenantId, bookId, stockCostEventId(batch.id, batch.attempt));
        if (journal.standing === 'POSTED') await stamp(db, ctx, bookId, { ...batch, journalId: journal.journalId });
        if (journal.standing === 'POSTED' || journal.standing === 'WAITING') return { batch, totals, done: journal.standing, journalId: journal.journalId };
        if (journal.standing === 'UNDONE') {
            // Its draft was discarded: the same sums are posted again, as the next attempt.
            await db.erpValueBatch.updateMany({ where: { id: batch.id, tenantId: ctx.tenantId, attempt: batch.attempt }, data: { attempt: { increment: 1 } } });
            batch.attempt += 1;
        }
        return { batch, totals, done: null, journalId: null };
    });
    if (!open) return { state: 'NONE' };
    if (open.done === 'POSTED') return { state: 'POSTED' };
    if (open.done === 'WAITING') return { state: 'WAITING', journalId: open.journalId };
    const { batch, totals } = open;
    const posted = await postErpSourceEvent(ctx, bookId, {
        eventId: stockCostEventId(batch.id, batch.attempt), sourceSystem: ERP_STOCK_COST_SOURCE, documentType: 'STOCK_VALUE', sourceId: batch.id, revision: batch.attempt, effectType: 'STOCK_VALUE',
        subledger: 'INVENTORY', entryDate: dateAsDay(batch.entryDay), memo: `Stock value, batch ${batch.batchNo}`,
        lines: totals.map((t) => ({ accountCode: t.accountCode, side: t.amountMinor > 0 ? 'DEBIT' as const : 'CREDIT' as const, amount: minorAsText(Math.abs(t.amountMinor)), currency: COSTING_CURRENCY, documentRef: `SV-${batch.batchNo}` })),
    });
    if (posted.status !== 'POSTED') return { state: 'WAITING', journalId: posted.id };
    await runCostingTx(ctx, async (db) => {
        await lockCostingBook(db, ctx, bookId);
        await stamp(db, ctx, bookId, { ...batch, journalId: posted.id });
    });
    return { state: 'POSTED' };
}

async function stamp(db: PrismaTx, ctx: RequestContext, bookId: string, batch: { id: string; batchNo: number; entryDay: Date; journalId: string | null }): Promise<void> {
    const done = await db.erpValueBatch.updateMany({
        where: { id: batch.id, tenantId: ctx.tenantId, batchStatus: 'PREPARED' }, data: { batchStatus: 'POSTED', journalId: batch.journalId, postedAt: new Date() },
    });
    if (done.count === 0) return;
    await logEvent(db, ctx, {
        action: 'ERP_STOCK_BATCH_POSTED', entityType: 'ErpValueBatch', entityId: batch.id,
        detailsJson: audit('erp_stock_batch_posted', { bookId, batchNo: batch.batchNo, day: dateAsDay(batch.entryDay), journalId: batch.journalId }),
    });
}

async function journalOf(db: PrismaTx, tenantId: string, bookId: string, eventId: string): Promise<{ standing: 'NONE' | 'POSTED' | 'WAITING' | 'UNDONE'; journalId: string | null }> {
    const found = await db.erpSourceEvent.findFirst({ where: { tenantId, bookId, eventId }, select: { journalId: true, journal: { select: { status: true } } } });
    if (!found) return { standing: 'NONE', journalId: null };
    const { status } = found.journal;
    return { standing: status === 'DISCARDED' ? 'UNDONE' : status === 'POSTED' ? 'POSTED' : 'WAITING', journalId: found.journalId };
}

/** The days still to post, for a screen. */
export async function countUnposted(db: PrismaTx, tenantId: string, bookId: string, untilDay?: string): Promise<number> {
    return db.erpValueEntry.count({
        where: { tenantId, bookId, ...(untilDay ? { entryDay: { lte: dayAsDate(untilDay) } } : {}), OR: [{ batchId: null }, { batchId: { in: await openBatchIds(db, tenantId, bookId) } }] },
    });
}

async function openBatchIds(db: PrismaTx, tenantId: string, bookId: string): Promise<string[]> {
    const rows = await db.erpValueBatch.findMany({ where: { tenantId, bookId, batchStatus: 'PREPARED' }, select: { id: true }, take: 100 });
    return rows.map((r) => r.id);
}
