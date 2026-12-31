/**
 * Valuing a book's stock (Inflect Business P26.1).
 *
 * A run reads the stock journal on from where the last one stopped, values
 * what it can, tries again what waited, settles supplier bills, and posts each
 * day's value to the ledger. Every step is a transaction of its own under the
 * book's lock and re-reads where it stands, so a run may stop anywhere, two
 * may be asked for at once, and the next one carries on.
 *
 * @module usecases/erp/costing/run
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { StockValuing } from '@/lib/erp/costing/run';
import { ConflictError } from '@/lib/errors/types';
import { assertErpPerson } from '../policy';
import { finishOpenBatch, openNextBatch } from './batches';
import { BILL_LINES_PER_STEP, readOrderLinesToSettle, settleOrderLines } from './bills';
import { loadCostingFacts, readNextStockLines, readWaitingLines, storeValuing, type HoldCursor } from './facts';
import { assertCostingActive, audit, lockCostingBook, runCostingTx } from './support';

/** What one step reads: whole movements, up to about this many lines. */
const PAGE = { movements: 500, lines: 1000 } as const;
const WAITING_PAGE = 500;
const RUN_BUDGET_MS = 20_000;

export interface StockCostingRun {
    /** Nothing was left to do when it ended. */
    done: boolean;
    movementLines: number;
    entries: number;
    /** Lines that waited and were valued now. */
    cleared: number;
    batchesPosted: number;
    /** Lines still waiting for a cost, a policy or an open month. */
    waiting: number;
    /** Order lines whose bills wait for goods or a valued stock. */
    billsWaiting: number;
    /** The draft journal a restricted account left, which holds up posting. */
    waitingJournalId: string | null;
}

/** Bring a book's stock value and its postings up to date. */
export async function runErpStockCosting(ctx: RequestContext, bookId: string, options: { budgetMs?: number } = {}): Promise<StockCostingRun> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    assertCostingActive();
    const until = Date.now() + (options.budgetMs ?? RUN_BUDGET_MS);
    const inTime = () => Date.now() < until;
    const run: StockCostingRun = { done: false, movementLines: 0, entries: 0, cleared: 0, batchesPosted: 0, waiting: 0, billsWaiting: 0, waitingJournalId: null };
    try {
        run.done = (await valueMovements(ctx, bookId, run, inTime)) && (await settleBills(ctx, bookId, run, inTime)) && (await postBatches(ctx, bookId, run, inTime));
    } finally {
        // A run that stopped part way says what it did all the same.
        if (run.movementLines + run.entries + run.batchesPosted > 0) await recordRun(ctx, bookId, run);
    }
    run.waiting = await runCostingTx(ctx, (db) => db.erpCostHold.count({ where: { tenantId: ctx.tenantId, bookId, clearedByEntryId: null } }));
    return run;
}

async function recordRun(ctx: RequestContext, bookId: string, run: StockCostingRun): Promise<void> {
    const { done, movementLines, entries, cleared, batchesPosted } = run;
    await runCostingTx(ctx, (db) => logEvent(db, ctx, {
        action: 'ERP_STOCK_COSTED', entityType: 'ErpBook', entityId: bookId, detailsJson: audit('erp_stock_costed', { done, movementLines, entries, cleared, batchesPosted }),
    }));
}

/** The journal, page by page, and after each page what was waiting. */
async function valueMovements(ctx: RequestContext, bookId: string, run: StockCostingRun, inTime: () => boolean): Promise<boolean> {
    for (let first = true; ; first = false) {
        const step = await valuePage(ctx, bookId);
        run.movementLines += step.lines;
        run.entries += step.entries;
        // A policy, a stated cost or an opened month may have freed lines with nothing new in the journal.
        if ((first || step.lines > 0) && !(await valueWaiting(ctx, bookId, run, inTime))) return false;
        if (!step.more) return true;
        if (!inTime()) return false;
    }
}

async function valuePage(ctx: RequestContext, bookId: string): Promise<{ lines: number; entries: number; more: boolean }> {
    return runCostingTx(ctx, async (db) => {
        const book = await lockCostingBook(db, ctx, bookId);
        const state = await db.erpCostingState.findFirst({ where: { tenantId: ctx.tenantId, bookId }, select: { throughMovementNumber: true } });
        if (!state) throw new ConflictError('No warehouse is valued in this book yet.', { reason: 'ERP_COST_NOT_SET_UP' });
        const page = await readNextStockLines(db, ctx.tenantId, book, state.throughMovementNumber, PAGE);
        if (page.through === state.throughMovementNumber) return { lines: 0, entries: 0, more: false };
        const valuing = new StockValuing(await loadCostingFacts(db, ctx.tenantId, book, { lines: page.lines }));
        valuing.valueFresh(page.lines);
        await storeValuing(db, ctx.tenantId, bookId, valuing);
        await db.erpCostingState.updateMany({ where: { tenantId: ctx.tenantId, bookId }, data: { throughMovementNumber: page.through } });
        return { lines: page.lines.length, entries: valuing.entries.length, more: page.more };
    });
}

/** Passes over what waits, until one frees nothing: a line valued may be what another waited for. */
async function valueWaiting(ctx: RequestContext, bookId: string, run: StockCostingRun, inTime: () => boolean): Promise<boolean> {
    for (let freed = 1; freed > 0;) {
        freed = 0;
        for (let after: HoldCursor | null = null, start = true; start || after !== null; start = false) {
            const cursor: HoldCursor | null = after;
            const step = await runCostingTx(ctx, async (db) => {
                const book = await lockCostingBook(db, ctx, bookId);
                const page = await readWaitingLines(db, ctx.tenantId, bookId, cursor, WAITING_PAGE);
                if (page.lines.length === 0) return { cleared: 0, entries: 0, next: page.next };
                const valuing = new StockValuing(await loadCostingFacts(db, ctx.tenantId, book, { lines: page.lines }));
                valuing.valueWaiting(page.lines, page.first);
                await storeValuing(db, ctx.tenantId, bookId, valuing);
                return { cleared: valuing.cleared.length, entries: valuing.entries.length, next: page.next };
            });
            freed += step.cleared;
            run.cleared += step.cleared;
            run.entries += step.entries;
            after = step.next;
            if (after !== null && !inTime()) return false;
        }
        if (freed > 0 && !inTime()) return false;
    }
    return true;
}

async function settleBills(ctx: RequestContext, bookId: string, run: StockCostingRun, inTime: () => boolean): Promise<boolean> {
    for (let after = ''; ;) {
        const cursor: string = after;
        const step = await runCostingTx(ctx, async (db) => {
            const book = await lockCostingBook(db, ctx, bookId);
            const ids = await readOrderLinesToSettle(db, ctx.tenantId, bookId, cursor, BILL_LINES_PER_STEP);
            if (ids.length === 0) return null;
            return { ...(await settleOrderLines(db, ctx.tenantId, book, ids)), last: ids[ids.length - 1], full: ids.length === BILL_LINES_PER_STEP };
        });
        if (!step) return true;
        run.entries += step.entries;
        run.billsWaiting += step.waiting;
        if (!step.full) return true;
        after = step.last;
        if (!inTime()) return false;
    }
}

async function postBatches(ctx: RequestContext, bookId: string, run: StockCostingRun, inTime: () => boolean): Promise<boolean> {
    for (;;) {
        const outcome = await finishOpenBatch(ctx, bookId);
        if (outcome.state === 'WAITING') {
            run.waitingJournalId = outcome.journalId;
            return false;
        }
        if (outcome.state === 'POSTED') {
            run.batchesPosted += 1;
            if (!inTime()) return false;
        }
        if (!(await openNextBatch(ctx, bookId))) return true;
    }
}
