/**
 * The closing entries of a month (Inflect Business P18.2): accruals and
 * prepayments that are taken back on a later day, the remeasurement of
 * foreign balances, corporate tax, the year-end transfer, and any other entry
 * the close needs. One person proposes, another approves, and only then does
 * the ledger's own posting service write the journal. The same entry never
 * posts twice.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, periodBounds } from '@/lib/erp/books';
import { mirrorLines, type AdjustmentLine } from '@/lib/erp/close/adjustments';
import { ERP_CLOSE_ADJUSTMENT_KINDS } from '@/lib/erp/close/codes';
import { ERP_CLOSE_SOURCE_SYSTEM } from '@/lib/erp/close/contract';
import { minorAsText } from '@/lib/erp/ledger';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { postErpSourceEvent } from '../journals';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanPeriodCode, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { buildAdjustmentInTx, recomputeAdjustmentInTx, type AdjustmentContent, type AdjustmentInput } from './adjustment-content';
import { CLOSE_ADJUSTMENTS_MAX } from './foreign-balances';
import { CLOSE_TX, refreshCloseRunInTx } from './items';
import { readCloseScopeInTx } from './scope';
import { assertVersion, assertWorking, commandReused, readCloseRunInTx, workingRunOfPeriodInTx } from './support';
import { approvedAloneInTx } from './approver';

/** Why an approver sends an entry back. */
export const ERP_CLOSE_ADJUSTMENT_REJECTION_CODES = ['WRONG_AMOUNT', 'WRONG_ACCOUNT', 'NOT_NEEDED', 'EVIDENCE_MISSING'] as const;

/** Entries taken back in one call; the answer says how many are left. */
const REVERSALS_PER_CALL = 50;

const adjustmentSelect = {
    id: true, tenantId: true, closeRunId: true, bookId: true, periodCode: true, adjustmentNo: true, adjustmentKind: true, contentJson: true, contentHash: true,
    reversesOn: true, evidenceReference: true, adjustmentStatus: true, journalId: true, reversalJournalId: true, proposedByUserId: true, decidedByUserId: true, approvedAlone: true,
    decidedAt: true, closedCode: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpCloseAdjustmentSelect;
type AdjustmentRow = Prisma.ErpCloseAdjustmentGetPayload<{ select: typeof adjustmentSelect }>;

const contentOf = (row: Pick<AdjustmentRow, 'contentJson'>) => row.contentJson as unknown as AdjustmentContent;

function adjustmentView(row: AdjustmentRow) {
    const { contentJson: _content, commandHash: _hash, tenantId: _tenant, reversesOn, ...rest } = row;
    const content = contentOf(row);
    return {
        ...rest, reversesOn: reversesOn ? dateAsDay(reversesOn) : null,
        lines: content.lines.map((l) => ({ ...l, amount: minorAsText(BigInt(l.amountMinor)) })),
        remeasurement: content.remeasurement ?? null, transfer: content.transfer ?? null,
    };
}

function adjustmentAudit(event: string, row: AdjustmentRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: row.bookId, periodCode: row.periodCode, closeRunId: row.closeRunId, adjustmentNo: row.adjustmentNo,
        adjustmentKind: row.adjustmentKind, contentHash: row.contentHash, ...more,
    };
}

async function readAdjustmentInTx(db: PrismaTx, ctx: RequestContext, bookId: string, adjustmentId: string): Promise<AdjustmentRow> {
    const row = isErpRecordId(bookId) && isErpRecordId(adjustmentId)
        ? await db.erpCloseAdjustment.findFirst({ where: { id: adjustmentId, bookId, tenantId: ctx.tenantId }, select: adjustmentSelect })
        : null;
    if (!row) throw notFound('Closing entry not found.');
    return row;
}

async function refreshLiveRun(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string, now: Date): Promise<void> {
    const run = await workingRunOfPeriodInTx(db, ctx, bookId, periodCode);
    if (run) await refreshCloseRunInTx(db, ctx, run, now);
}

// ─── Propose, withdraw ────────────────────────────────────────────────────

/** Propose a closing entry. The same command answers the same entry. */
export async function proposeErpCloseAdjustment(
    ctx: RequestContext, bookId: string, runId: string, input: AdjustmentInput & { evidenceReference: string; commandId: string },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseAdjustment', runId);
    const commandId = assertErpCommandId(input.commandId);
    oneOf(input.adjustmentKind, ERP_CLOSE_ADJUSTMENT_KINDS, 'adjustmentKind');
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const commandHash = erpFingerprint({ ...input, bookId, runId, evidenceReference, by: ctx.userId });
    const result = await runInTenantContext(ctx, async (db) => {
        await readCloseRunInTx(db, ctx, bookId, runId);
        await lockTaxBook(db, bookId);
        const before = await db.erpCloseAdjustment.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: adjustmentSelect });
        if (before) {
            if (before.commandHash !== commandHash) commandReused();
            return { ...adjustmentView(before), replayed: true };
        }
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        assertWorking(run);
        const scope = await readCloseScopeInTx(db, ctx.tenantId, bookId, run.periodCode);
        const { content, reversesOn } = await buildAdjustmentInTx(db, scope, input);
        const last = await db.erpCloseAdjustment.findFirst({
            where: { tenantId: ctx.tenantId, bookId, periodCode: run.periodCode }, orderBy: { adjustmentNo: 'desc' }, select: { adjustmentNo: true },
        });
        const live = await db.erpCloseAdjustment.count({
            where: { tenantId: ctx.tenantId, bookId, periodCode: run.periodCode, adjustmentStatus: { in: ['PROPOSED', 'POSTED'] } },
        });
        if (live >= CLOSE_ADJUSTMENTS_MAX) throw new ConflictError('A month holds at most 500 closing entries.', { reason: 'ERP_CLOSE_TOO_LARGE', max: CLOSE_ADJUSTMENTS_MAX });
        const row = await db.erpCloseAdjustment.create({
            data: {
                tenantId: ctx.tenantId, closeRunId: run.id, bookId, periodCode: run.periodCode, adjustmentNo: (last?.adjustmentNo ?? 0) + 1,
                adjustmentKind: input.adjustmentKind, contentJson: asJson(content), contentHash: contentHashOf({ content, reversesOn }),
                reversesOn: reversesOn ? dayAsDate(reversesOn) : null, evidenceReference, proposedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: adjustmentSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_ADJUSTMENT_PROPOSED', entityType: 'ErpCloseAdjustment', entityId: row.id, detailsJson: adjustmentAudit('erp_close_adjustment_proposed', row),
        });
        await refreshCloseRunInTx(db, ctx, run, new Date());
        return { ...adjustmentView(row), replayed: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

/** An entry whose journal was already written is finished by approving it again, never by sending it back. */
async function assertNoLiveJournalInTx(db: PrismaTx, row: AdjustmentRow): Promise<void> {
    const event = await db.erpSourceEvent.findFirst({
        where: { tenantId: row.tenantId, bookId: row.bookId, sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, sourceId: row.id, journal: { status: { not: 'DISCARDED' } } },
        select: { journalId: true },
    });
    if (event) {
        throw new ConflictError('The journal of this entry is already written. Approve the entry again to finish it.', { reason: 'ERP_CLOSE_ADJUSTMENT_JOURNAL_WRITTEN', journalId: event.journalId });
    }
}

async function closeProposal(
    ctx: RequestContext, bookId: string, adjustmentId: string, expectedVersion: number, target: 'REJECTED' | 'WITHDRAWN', closedCode: string,
) {
    const result = await runInTenantContext(ctx, async (db) => {
        await readAdjustmentInTx(db, ctx, bookId, adjustmentId);
        await lockTaxBook(db, bookId);
        const row = await readAdjustmentInTx(db, ctx, bookId, adjustmentId);
        if (target === 'WITHDRAWN' && row.proposedByUserId !== ctx.userId) return { notYours: true as const };
        if (row.adjustmentStatus === target && row.version === expectedVersion + 1 && row.decidedByUserId === ctx.userId) return { ...adjustmentView(row), replayed: true };
        if (row.adjustmentStatus !== 'PROPOSED') throw new ConflictError('This entry was already decided.', { reason: 'ERP_CLOSE_ADJUSTMENT_STATE', adjustmentStatus: row.adjustmentStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('closing entry', adjustmentView(row));
        await assertNoLiveJournalInTx(db, row);
        const now = new Date();
        const closed = await db.erpCloseAdjustment.update({
            where: { id: row.id }, data: { adjustmentStatus: target, closedCode, decidedByUserId: ctx.userId, decidedAt: now, version: row.version + 1 }, select: adjustmentSelect,
        });
        await logEvent(db, ctx, {
            action: target === 'REJECTED' ? 'ERP_CLOSE_ADJUSTMENT_REJECTED' : 'ERP_CLOSE_ADJUSTMENT_WITHDRAWN', entityType: 'ErpCloseAdjustment', entityId: row.id,
            detailsJson: adjustmentAudit(target === 'REJECTED' ? 'erp_close_adjustment_rejected' : 'erp_close_adjustment_withdrawn', closed, { closedCode }),
        });
        await refreshLiveRun(db, ctx, bookId, row.periodCode, now);
        return { ...adjustmentView(closed), replayed: false };
    }, CLOSE_TX);
    if ('notYours' in result) {
        await recordErpDenial(ctx, 'ErpCloseAdjustment', adjustmentId, 'ERP_CLOSE_NOT_PROPOSER');
        throw forbidden('Only the person who proposed the entry withdraws it.', { reason: 'ERP_CLOSE_NOT_PROPOSER' });
    }
    await moduleTasksChanged(ctx);
    return result;
}

export async function withdrawErpCloseAdjustment(ctx: RequestContext, bookId: string, adjustmentId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseAdjustment', adjustmentId);
    return closeProposal(ctx, bookId, adjustmentId, assertVersion(input.expectedVersion), 'WITHDRAWN', 'WITHDRAWN');
}

// ─── Decide ───────────────────────────────────────────────────────────────

function journalLines(lines: readonly AdjustmentLine[]) {
    return lines.map((l) => ({
        accountCode: l.accountCode, side: l.side, amount: minorAsText(BigInt(l.amountMinor)),
        costCenter: l.costCenter ?? null, project: l.project ?? null, department: l.department ?? null,
    }));
}

/** The entry still stands as proposed, and a computed one still says what the books say. */
async function assertPostable(db: PrismaTx, ctx: RequestContext, bookId: string, adjustmentId: string, expectedVersion: number): Promise<AdjustmentRow> {
    const row = await readAdjustmentInTx(db, ctx, bookId, adjustmentId);
    if (row.adjustmentStatus !== 'PROPOSED') throw new ConflictError('This entry was already decided.', { reason: 'ERP_CLOSE_ADJUSTMENT_STATE', adjustmentStatus: row.adjustmentStatus });
    if (row.version !== expectedVersion) throw erpStaleVersion('closing entry', adjustmentView(row));
    assertWorking(await readCloseRunInTx(db, ctx, bookId, row.closeRunId));
    const now = await recomputeAdjustmentInTx(db, row, contentOf(row));
    if (contentHashOf({ content: now, reversesOn: row.reversesOn ? dateAsDay(row.reversesOn) : null }) !== row.contentHash) {
        throw new ConflictError('The books moved since this entry was computed. Withdraw it and propose it again.', { reason: 'ERP_CLOSE_ADJUSTMENT_OUTDATED' });
    }
    return row;
}

async function refuseOwnEntry(ctx: RequestContext, adjustmentId: string): Promise<never> {
    await recordErpDenial(ctx, 'ErpCloseAdjustment', adjustmentId, 'ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL');
    throw forbidden('Somebody other than the person who proposed the entry approves it.', { reason: 'ERP_CLOSE_ADJUSTMENT_SELF_APPROVAL' });
}

/**
 * Approve a closing entry and post it, or send it back. The proposer approves
 * their own only where the book's owner allows it. The journal is written
 * first, by the ledger's posting service; asking again after an interruption
 * finds that journal and finishes.
 */
export async function decideErpCloseAdjustment(
    ctx: RequestContext, bookId: string, adjustmentId: string, input: { decision: 'APPROVE' | 'REJECT'; rejectionCode?: string; expectedVersion: number },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCloseAdjustment', adjustmentId);
    const expectedVersion = assertVersion(input.expectedVersion);
    if (oneOf(input.decision, ['APPROVE', 'REJECT'] as const, 'decision') === 'REJECT') {
        return closeProposal(ctx, bookId, adjustmentId, expectedVersion, 'REJECTED', oneOf(input.rejectionCode, ERP_CLOSE_ADJUSTMENT_REJECTION_CODES, 'rejectionCode'));
    }
    const asked = await runInTenantContext(ctx, async (db) => {
        const row = await readAdjustmentInTx(db, ctx, bookId, adjustmentId);
        if (row.adjustmentStatus === 'POSTED' && row.version >= expectedVersion + 1 && row.decidedByUserId === ctx.userId) return { done: adjustmentView(row) };
        if (row.adjustmentStatus !== 'PROPOSED') throw new ConflictError('This entry was already decided.', { reason: 'ERP_CLOSE_ADJUSTMENT_STATE', adjustmentStatus: row.adjustmentStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('closing entry', adjustmentView(row));
        if ((await approvedAloneInTx(db, ctx, bookId, row.proposedByUserId)) === null) return { selfApproval: true as const };
        return { row };
    }, CLOSE_TX);
    if ('done' in asked) return { ...asked.done, replayed: true };
    if ('selfApproval' in asked) return refuseOwnEntry(ctx, adjustmentId);
    const { row } = asked;
    const lines = contentOf(row).lines;
    let journalId: string | null = null;
    if (lines.length > 0) {
        const journal = await postErpSourceEvent(ctx, bookId, {
            eventId: `erp_close:${row.id}:adjust`, sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, documentType: row.adjustmentKind, sourceId: row.id, revision: 1, effectType: 'ADJUST',
            entryDate: periodBounds(row.periodCode).endsOn, lines: journalLines(lines),
            precondition: async (db) => {
                const again = await assertPostable(db, ctx, bookId, adjustmentId, expectedVersion);
                if ((await approvedAloneInTx(db, ctx, bookId, again.proposedByUserId)) === null) await refuseOwnEntry(ctx, adjustmentId);
            },
        });
        assertJournalPosted(journal);
        journalId = journal.id;
    }
    const result = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, bookId);
        const current = await readAdjustmentInTx(db, ctx, bookId, adjustmentId);
        // A second request that finds the first one's stamp answers with it.
        if (journalId !== null && current.adjustmentStatus === 'POSTED' && current.journalId === journalId) return { ...adjustmentView(current), replayed: true };
        if (journalId === null) await assertPostable(db, ctx, bookId, adjustmentId, expectedVersion);
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, current.proposedByUserId);
        if (approvedAlone === null) return refuseOwnEntry(ctx, adjustmentId);
        const now = new Date();
        const posted = await db.erpCloseAdjustment.update({
            where: { id: row.id }, data: { adjustmentStatus: 'POSTED', journalId, decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, version: current.version + 1 }, select: adjustmentSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_ADJUSTMENT_POSTED', entityType: 'ErpCloseAdjustment', entityId: row.id, detailsJson: adjustmentAudit('erp_close_adjustment_posted', posted, { journalId, approvedAlone }),
        });
        await refreshLiveRun(db, ctx, bookId, row.periodCode, now);
        return { ...adjustmentView(posted), replayed: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

function assertJournalPosted(journal: { id: string; status: string }): void {
    if (journal.status === 'DISCARDED') {
        throw new ConflictError('The journal of this entry was discarded. Send the entry back and propose it again.', { reason: 'ERP_CLOSE_ADJUSTMENT_DISCARDED', journalId: journal.id });
    }
    if (journal.status !== 'POSTED') {
        throw new ConflictError('The journal touches a restricted account and waits for another person to post it. Then approve this entry again.', {
            reason: 'ERP_CLOSE_ADJUSTMENT_AWAITS_JOURNAL', journalId: journal.id,
        });
    }
}

// ─── Taking entries back ──────────────────────────────────────────────────

/**
 * The journal that takes an entry back: the one a person drafted or posted by
 * hand, else the entry's own. Which it is is asked under the book's lock, in
 * the transaction that posts, so the two are never both made.
 */
async function reversalOf(ctx: RequestContext, bookId: string, row: AdjustmentRow): Promise<{ id: string; status: string }> {
    let byHand: { id: string; status: string } | null = null;
    try {
        return await postErpSourceEvent(ctx, bookId, {
            eventId: `erp_close:${row.id}:reverse`, sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, documentType: row.adjustmentKind, sourceId: row.id, revision: 1, effectType: 'REVERSAL',
            entryDate: dateAsDay(row.reversesOn as Date), lines: journalLines(mirrorLines(contentOf(row).lines)),
            precondition: async (db) => {
                byHand = await db.erpJournal.findFirst({
                    where: { tenantId: ctx.tenantId, bookId, reversesJournalId: row.journalId as string, status: { not: 'DISCARDED' } }, select: { id: true, status: true },
                });
                if (byHand) throw new ConflictError('This entry was reversed by hand.', { reason: 'ERP_CLOSE_REVERSED_BY_HAND' });
            },
        });
    } catch (err) {
        if (byHand) return byHand;
        throw err;
    }
}

/**
 * Post the reversals and releases due in a month, each on its own day. Safe
 * to ask again: an entry already taken back is not taken back twice.
 */
export async function postDueErpCloseReversals(ctx: RequestContext, bookId: string, input: { periodCode: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseAdjustment', bookId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const bounds = periodBounds(periodCode);
    const where = {
        tenantId: ctx.tenantId, bookId, adjustmentStatus: 'POSTED', reversalJournalId: null, reversesOn: { gte: dayAsDate(bounds.startsOn), lte: dayAsDate(bounds.endsOn) },
    };
    const rows = await runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode }, select: { status: true } });
        if (!period) throw notFound('Period not found.');
        if (period.status !== 'OPEN') throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        return db.erpCloseAdjustment.findMany({ where, orderBy: [{ reversesOn: 'asc' }, { id: 'asc' }], take: REVERSALS_PER_CALL, select: adjustmentSelect });
    }, CLOSE_TX);
    const reversed: Array<{ adjustmentId: string; journalId: string }> = [];
    const awaiting: Array<{ adjustmentId: string; journalId: string; journalStatus: string }> = [];
    for (const row of rows) {
        const journal = await reversalOf(ctx, bookId, row);
        if (journal.status !== 'POSTED') {
            awaiting.push({ adjustmentId: row.id, journalId: journal.id, journalStatus: journal.status });
            continue;
        }
        await runInTenantContext(ctx, async (db) => {
            await lockTaxBook(db, bookId);
            const current = await readAdjustmentInTx(db, ctx, bookId, row.id);
            if (current.reversalJournalId) return;
            const done = await db.erpCloseAdjustment.update({
                where: { id: row.id }, data: { reversalJournalId: journal.id, version: current.version + 1 }, select: adjustmentSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_CLOSE_ADJUSTMENT_REVERSED', entityType: 'ErpCloseAdjustment', entityId: row.id,
                detailsJson: adjustmentAudit('erp_close_adjustment_reversed', done, { reversalJournalId: journal.id }),
            });
        }, CLOSE_TX);
        reversed.push({ adjustmentId: row.id, journalId: journal.id });
    }
    const remaining = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, bookId);
        await refreshLiveRun(db, ctx, bookId, periodCode, new Date());
        return db.erpCloseAdjustment.count({ where });
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return { periodCode, reversed, awaiting, remaining };
}

export async function listErpCloseAdjustments(ctx: RequestContext, bookId: string, runId: string, query: { limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpCloseRun', runId);
    return runInTenantContext(ctx, async (db) => {
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        const take = erpPageSize(query.limit);
        const rows = await db.erpCloseAdjustment.findMany({
            where: { tenantId: ctx.tenantId, closeRunId: run.id }, orderBy: { adjustmentNo: 'desc' }, take: take + 1, select: adjustmentSelect,
        });
        return { adjustments: rows.slice(0, take).map(adjustmentView), truncated: rows.length > take };
    }, CLOSE_TX);
}
