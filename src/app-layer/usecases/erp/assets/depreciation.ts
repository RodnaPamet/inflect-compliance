/**
 * A month's depreciation (Inflect Business P18.1).
 *
 * One person prepares the batch: what every asset held at the month's end is
 * due through it, for accounting and for tax. Another approves it, and its
 * accounting lines are posted as one journal; the tax lines are stored and
 * never posted. Amounts are cumulative, so a month prepared twice is due
 * nothing the second time and an asset approved late catches up.
 *
 * Approving works the batch out again. When anything it rests on changed
 * since, the batch is discarded and somebody prepares it anew. The journal is
 * posted first and the batch stamped afterwards; a batch that stopped in
 * between is finished by approving it again, and holds back every other batch
 * and change until then.
 *
 * @module usecases/erp/assets/depreciation
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, notFound } from '@/lib/errors/types';
import { periodBounds } from '@/lib/erp/books';
import { ERP_MAX_JOURNAL_LINES, ERP_MAX_MINOR } from '@/lib/erp/ledger';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { depreciationPostings, dueLines, type AssetPostingLine, type DueLine } from '@/lib/erp/assets/register';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId } from '../policy';
import { cleanPeriodCode, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { requireRegisterInTx } from './register';
import {
    ASSET_CLOSED_CODES, ASSET_CURRENCY, assertAssetAccounts, assertNoJournalStands, assertNothingUnfinished, assertPeriodOpen, assetEventIds, audit, journalToFinishInTx, postAssetJournal, refuseBeforeEuro, refuseSelfApproval,
} from './support';
import { approvedAloneInTx } from '../close/approver';

export const DEPRECIATION_RUN_STATUSES = ['PREPARED', 'POSTED', 'DISCARDED'] as const;
/** Lines are written in groups, so one statement never grows with the register. */
const LINES_PER_WRITE = 1000;

const runSelect = {
    id: true, bookId: true, periodCode: true, runNo: true, currency: true, runStatus: true, contentHash: true, bookTotalMinor: true, taxTotalMinor: true, journalId: true,
    preparedByUserId: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, closedCode: true, closedByUserId: true, closedAt: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpDepreciationRunSelect;
type RunRow = Prisma.ErpDepreciationRunGetPayload<{ select: typeof runSelect }>;

function runView(r: RunRow) {
    const { commandHash: _commandHash, bookTotalMinor, taxTotalMinor, ...rest } = r;
    return { ...rest, bookTotalMinor: String(bookTotalMinor), taxTotalMinor: String(taxTotalMinor) };
}
export type ErpDepreciationRunView = ReturnType<typeof runView>;

async function readRun(db: PrismaTx, ctx: RequestContext, bookId: string, runId: string): Promise<RunRow> {
    const row = isErpRecordId(runId) ? await db.erpDepreciationRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId, bookId }, select: runSelect }) : null;
    if (!row) throw notFound('Depreciation batch not found.');
    return row;
}

interface Batch {
    lines: DueLine[];
    postings: AssetPostingLine[];
    bookTotalMinor: number;
    taxTotalMinor: number;
    contentHash: string;
}

/** What a month is due now. */
async function planBatch(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string): Promise<Batch> {
    const assets = await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: periodCode, disposedSince: periodBounds(periodCode).startsOn });
    const lines = dueLines(assets, periodCode);
    const postings = depreciationPostings(assets, lines, periodCode);
    const total = (purpose: string) => lines.reduce((n, l) => (l.purpose === purpose ? n + l.amountMinor : n), 0);
    return { lines, postings, bookTotalMinor: total('BOOK'), taxTotalMinor: total('TAX'), contentHash: contentHashOf({ bookId, periodCode, lines, postings }) };
}

/**
 * The accounts an asset froze when it was approved, still what the register
 * posts to: a restricted one would leave the month as a draft journal.
 */
async function assertBatchAccounts(db: PrismaTx, ctx: RequestContext, bookId: string, postings: readonly AssetPostingLine[]): Promise<void> {
    const codes = (side: AssetPostingLine['side']) => [...new Set(postings.filter((p) => p.side === side).map((p) => p.accountCode))];
    await assertAssetAccounts(db, ctx, bookId, [
        ...codes('DEBIT').map((code) => ({ field: 'expenseAccount', code, mayAskFor: ['COST_CENTER', 'DEPARTMENT'] })), ...codes('CREDIT').map((code) => ({ field: 'accumulatedAccount', code })),
    ]);
}

/** Months are charged in order: an earlier open month that is due comes first. */
async function assertEarlierCharged(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string): Promise<void> {
    const earlier = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, status: 'OPEN', periodCode: { lt: periodCode, gte: '2026-01' } }, select: { periodCode: true }, orderBy: { periodCode: 'desc' },
    });
    if (!earlier) return;
    const assets = await requireRegisterInTx(db, ctx.tenantId, bookId, { throughPeriod: earlier.periodCode, disposedSince: periodBounds(earlier.periodCode).startsOn });
    if (dueLines(assets, earlier.periodCode).length > 0) {
        throw new ConflictError('An earlier open month has depreciation to post first.', { reason: 'ERP_DEPRECIATION_EARLIER_DUE', periodCode: earlier.periodCode });
    }
}

export async function prepareErpDepreciation(ctx: RequestContext, bookId: string, input: { commandId: string; periodCode: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const periodCode = cleanPeriodCode(input.periodCode);
    refuseBeforeEuro(`${periodCode}-01`, 'periodCode');
    const commandHash = erpFingerprint({ command: 'depreciation.prepare', bookId, periodCode, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const earlier = await db.erpDepreciationRun.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: runSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...runView(earlier), replayed: true };
        }
        const waiting = await db.erpDepreciationRun.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode, runStatus: 'PREPARED' }, select: { id: true } });
        if (waiting) throw new ConflictError('A batch for this month waits for approval.', { reason: 'ERP_DEPRECIATION_ALREADY_PREPARED', runId: waiting.id });
        await assertPeriodOpen(db, ctx, bookId, periodCode);
        await assertNothingUnfinished(db, ctx, bookId);
        await assertEarlierCharged(db, ctx, bookId, periodCode);
        const batch = await planBatch(db, ctx, bookId, periodCode);
        if (batch.lines.length === 0) throw new ConflictError('Nothing is due for this month.', { reason: 'ERP_DEPRECIATION_NOTHING_DUE', periodCode });
        if (batch.postings.length > ERP_MAX_JOURNAL_LINES || batch.bookTotalMinor > ERP_MAX_MINOR || batch.taxTotalMinor > ERP_MAX_MINOR) {
            throw new ConflictError('This month is larger than one journal takes. Share costs between fewer cost centres.', { reason: 'ERP_DEPRECIATION_TOO_LARGE' });
        }
        await assertBatchAccounts(db, ctx, bookId, batch.postings);
        const newest = await db.erpDepreciationRun.aggregate({ where: { tenantId: ctx.tenantId, bookId, periodCode }, _max: { runNo: true } });
        const run = await db.erpDepreciationRun.create({
            data: {
                tenantId: ctx.tenantId, bookId, periodCode, runNo: (newest._max.runNo ?? 0) + 1, currency: ASSET_CURRENCY, contentHash: batch.contentHash,
                bookTotalMinor: batch.bookTotalMinor, taxTotalMinor: batch.taxTotalMinor, preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: runSelect,
        });
        for (let at = 0; at < batch.lines.length; at += LINES_PER_WRITE) {
            await db.erpDepreciationLine.createMany({
                data: batch.lines.slice(at, at + LINES_PER_WRITE).map((l) => ({
                    tenantId: ctx.tenantId, runId: run.id, assetId: l.assetId, componentId: l.componentId, schedulePurpose: l.purpose, periodCode, amountMinor: l.amountMinor, cumulativeMinor: l.cumulativeMinor,
                })),
            });
        }
        await logEvent(db, ctx, {
            action: 'ERP_DEPRECIATION_PREPARED', entityType: 'ErpDepreciationRun', entityId: run.id,
            detailsJson: audit('erp_depreciation_prepared', { bookId, periodCode, runNo: run.runNo, bookTotalMinor: String(run.bookTotalMinor), taxTotalMinor: String(run.taxTotalMinor), lines: batch.lines.length, contentHash: run.contentHash }),
        });
        return { ...runView(run), replayed: false };
    });
}

async function moveRun(db: PrismaTx, ctx: RequestContext, run: RunRow, data: Prisma.ErpDepreciationRunUncheckedUpdateManyInput, action: string, event: string): Promise<RunRow> {
    const moved = await db.erpDepreciationRun.updateMany({ where: { id: run.id, tenantId: ctx.tenantId, version: run.version, runStatus: 'PREPARED' }, data: { ...data, version: run.version + 1 } });
    if (moved.count !== 1) throw erpStaleVersion('depreciation batch', runView(run));
    const row = await readRun(db, ctx, run.bookId, run.id);
    await logEvent(db, ctx, {
        action, entityType: 'ErpDepreciationRun', entityId: row.id,
        detailsJson: audit(event, { bookId: row.bookId, periodCode: row.periodCode, runNo: row.runNo, journalId: row.journalId, bookTotalMinor: String(row.bookTotalMinor), taxTotalMinor: String(row.taxTotalMinor), closedCode: row.closedCode, ...(row.approvedByUserId ? { approvedAlone: row.approvedAlone } : {}), version: row.version }),
    });
    return row;
}

function assertPrepared(run: RunRow, expectedVersion: number): void {
    if (run.runStatus !== 'PREPARED') throw new ConflictError('The batch is not waiting for approval.', { reason: 'ERP_DEPRECIATION_STATE', runStatus: run.runStatus });
    if (run.version !== expectedVersion) throw erpStaleVersion('depreciation batch', runView(run));
}

const CHANGED = 'ERP_DEPRECIATION_CHANGED';
function changedSince(): ConflictError {
    return new ConflictError('An asset or a charge changed since this batch was prepared. Prepare the month again.', { reason: CHANGED });
}

/** Approve a prepared batch and post its journal. */
export async function approveErpDepreciation(ctx: RequestContext, bookId: string, runId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpDepreciationRun', runId);
    const ready = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const run = await readRun(db, ctx, bookId, runId);
        if (run.runStatus === 'POSTED' && run.version === input.expectedVersion + 1 && run.approvedByUserId === ctx.userId) return { kind: 'DONE' as const, run };
        assertPrepared(run, input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, run.preparedByUserId)) === null) return { kind: 'SELF' as const };
        const journalId = await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.depreciation(run.id));
        if (journalId) return { kind: 'READY' as const, run, journalId, postings: [] };
        await assertPeriodOpen(db, ctx, bookId, run.periodCode);
        await assertNothingUnfinished(db, ctx, bookId, run.id);
        const batch = await planBatch(db, ctx, bookId, run.periodCode);
        if (batch.contentHash !== run.contentHash) {
            await moveRun(db, ctx, run, { runStatus: 'DISCARDED', closedCode: 'SOURCE_CHANGED', closedByUserId: ctx.userId, closedAt: now }, 'ERP_DEPRECIATION_DISCARDED', 'erp_depreciation_discarded');
            return { kind: 'CHANGED' as const };
        }
        await assertBatchAccounts(db, ctx, bookId, batch.postings);
        return { kind: 'READY' as const, run, journalId: null, postings: batch.postings };
    });
    if (ready.kind === 'SELF') return refuseSelfApproval(ctx, 'ErpDepreciationRun', runId);
    if (ready.kind === 'DONE') return { ...runView(ready.run), replayed: true };
    // Thrown after the commit, so the batch stays discarded.
    if (ready.kind === 'CHANGED') throw changedSince();

    const { run, postings } = ready;
    const recheck = async (db: PrismaTx) => {
        assertPrepared(await readRun(db, ctx, bookId, runId), input.expectedVersion);
        if ((await approvedAloneInTx(db, ctx, bookId, run.preparedByUserId)) === null) return refuseSelfApproval(ctx, 'ErpDepreciationRun', runId);
        await assertNothingUnfinished(db, ctx, bookId, runId);
        const batch = await planBatch(db, ctx, bookId, run.periodCode);
        if (batch.contentHash !== run.contentHash) throw changedSince();
        await assertBatchAccounts(db, ctx, bookId, batch.postings);
    };
    const journalId = ready.journalId ?? (postings.length === 0 ? null : await postAssetJournal(ctx, bookId, {
        eventId: assetEventIds.depreciation(run.id), documentType: 'DEPRECIATION', sourceId: run.id, effectType: 'DEPRECIATE', entryDate: periodBounds(run.periodCode).endsOn,
        memo: `Depreciation ${run.periodCode}/${run.runNo}`, documentRef: `${run.periodCode}/${run.runNo}`,
    }, postings, recheck));

    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, bookId);
        const current = await readRun(db, ctx, bookId, runId);
        if (current.runStatus === 'POSTED' && current.version === input.expectedVersion + 1 && current.approvedByUserId === ctx.userId) return { ...runView(current), replayed: true };
        if (journalId === null) {
            await assertPeriodOpen(db, ctx, bookId, run.periodCode);
            await recheck(db);
        }
        assertPrepared(current, input.expectedVersion);
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, current.preparedByUserId);
        if (approvedAlone === null) return refuseSelfApproval(ctx, 'ErpDepreciationRun', runId);
        // Reversed since it was read: what no longer stands is not stamped.
        if (journalId !== null) await journalToFinishInTx(db, ctx.tenantId, bookId, assetEventIds.depreciation(run.id));
        const row = await moveRun(db, ctx, current, { runStatus: 'POSTED', approvedByUserId: ctx.userId, approvedAlone, approvedAt: now, journalId }, 'ERP_DEPRECIATION_POSTED', 'erp_depreciation_posted');
        return { ...runView(row), replayed: false };
    });
}

/** Set a prepared batch aside. */
export async function discardErpDepreciation(ctx: RequestContext, bookId: string, runId: string, input: { expectedVersion: number; closedCode: string }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpDepreciationRun', runId);
    const closedCode = oneOf(input.closedCode, ASSET_CLOSED_CODES, 'closedCode');
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const run = await readRun(db, ctx, bookId, runId);
        if (run.runStatus === 'DISCARDED' && run.version === input.expectedVersion + 1 && run.closedByUserId === ctx.userId && run.closedCode === closedCode) return { ...runView(run), replayed: true };
        assertPrepared(run, input.expectedVersion);
        await assertNoJournalStands(db, ctx.tenantId, bookId, assetEventIds.depreciation(run.id));
        const row = await moveRun(db, ctx, run, { runStatus: 'DISCARDED', closedCode, closedByUserId: ctx.userId, closedAt: now }, 'ERP_DEPRECIATION_DISCARDED', 'erp_depreciation_discarded');
        return { ...runView(row), replayed: false };
    });
}

export async function listErpDepreciationRuns(ctx: RequestContext, bookId: string, query: { periodCode?: string; runStatus?: string; cursor?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    const where: Prisma.ErpDepreciationRunWhereInput = {
        tenantId: ctx.tenantId, bookId, ...(query.periodCode ? { periodCode: cleanPeriodCode(query.periodCode) } : {}),
        ...(query.runStatus ? { runStatus: oneOf(query.runStatus, DEPRECIATION_RUN_STATUSES, 'runStatus') } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.erpDepreciationRun.findMany({
            where, select: runSelect, orderBy: [{ periodCode: 'desc' }, { runNo: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { runs: page.map(runView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/** One batch, with a page of its lines in the register's order. */
export async function getErpDepreciationRun(ctx: RequestContext, bookId: string, runId: string, query: { cursor?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpDepreciationRun', runId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const run = await readRun(db, ctx, bookId, runId);
        const lines = await db.erpDepreciationLine.findMany({
            where: { tenantId: ctx.tenantId, runId: run.id },
            select: {
                id: true, assetId: true, componentId: true, schedulePurpose: true, amountMinor: true, cumulativeMinor: true,
                asset: { select: { assetNumber: true, label: true } }, component: { select: { componentNo: true, label: true } },
            },
            orderBy: [{ asset: { assetNumber: 'asc' } }, { component: { componentNo: 'asc' } }, { schedulePurpose: 'asc' }, { id: 'asc' }], take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = lines.slice(0, take);
        return {
            ...runView(run),
            lines: page.map((l) => ({
                id: l.id, assetId: l.assetId, assetNumber: l.asset.assetNumber, assetLabel: l.asset.label, componentId: l.componentId, componentNo: l.component.componentNo, componentLabel: l.component.label,
                purpose: l.schedulePurpose, amountMinor: String(l.amountMinor), cumulativeMinor: String(l.cumulativeMinor),
            })),
            nextCursor: lines.length > take ? page[page.length - 1].id : null,
        };
    });
}
