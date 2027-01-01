/**
 * Reopening a closed month (Inflect Business P18.2). One person asks, with a
 * code and a reference, another approves, and only the latest closed month
 * reopens. The first close stays as it was: its run, its snapshots and every
 * filed or approved declaration are kept, and the answer lists what now has
 * to be corrected, or checked.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { isPeriodCode } from '@/lib/erp/books';
import { ERP_REOPENING_CODES } from '@/lib/erp/close/codes';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, isErpRecordId, recordErpDenial } from '../policy';
import { acceptedMonthlyFilesInTx } from '../filing/standing';
import { invalidateStatementsInTx } from '../statements/invalidate';
import { asJson, cleanPeriodCode, cleanTaxRef, frozenPackagesInTx, invalidateDraftsInTx, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { assertVersion, commandReused } from './support';
import { approvedAloneInTx } from './approver';

/** Why an approver refuses to reopen a month. */
export const ERP_REOPENING_REJECTION_CODES = ['NOT_NEEDED', 'CORRECT_IN_OPEN_MONTH', 'EVIDENCE_MISSING'] as const;

const reopeningSelect = {
    id: true, bookId: true, periodId: true, periodCode: true, periodVersion: true, closeRunId: true, requestCode: true, evidenceReference: true, reopeningStatus: true,
    effectsJson: true, requestedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true, closedCode: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpPeriodReopeningSelect;
type ReopeningRow = Prisma.ErpPeriodReopeningGetPayload<{ select: typeof reopeningSelect }>;

/** What reopening a month did to work made from it. */
export interface ReopeningEffects {
    /** Declarations not yet approved, sent back. */
    readonly packagesInvalidated: readonly string[];
    /** Approved or filed declarations kept as they are, to be corrected by a new one. */
    readonly packagesToCorrect: ReadonlyArray<{ readonly id: string; readonly taxService: string; readonly packageStatus: string }>;
    readonly statementsInvalidated: readonly string[];
    readonly statementsToCorrect: readonly string[];
    /** SAF-T files НАП accepted for the month. Whether one is sent again shows once the month is closed. Absent on an older reopening. */
    readonly filesToCheck?: ReadonlyArray<{ readonly id: string; readonly filingService: string }>;
}

function reopeningView(row: ReopeningRow) {
    const { commandHash: _hash, effectsJson, ...rest } = row;
    return { ...rest, effects: effectsJson as unknown as ReopeningEffects | null };
}

function reopeningAudit(event: string, row: ReopeningRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: row.bookId, periodCode: row.periodCode, periodVersion: row.periodVersion, closeRunId: row.closeRunId, requestCode: row.requestCode, ...more,
    };
}

async function readReopeningInTx(db: PrismaTx, ctx: RequestContext, bookId: string, reopeningId: string): Promise<ReopeningRow> {
    const row = isErpRecordId(bookId) && isErpRecordId(reopeningId)
        ? await db.erpPeriodReopening.findFirst({ where: { id: reopeningId, bookId, tenantId: ctx.tenantId }, select: reopeningSelect })
        : null;
    if (!row) throw notFound('Reopening request not found.');
    return row;
}

/** The month as it was closed at the named version, and nothing after it closed. */
async function assertReopenableInTx(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string, periodVersion: number) {
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, periodCode }, select: { id: true, periodCode: true, status: true, version: true, startsOn: true },
    });
    if (!period) throw notFound('Period not found.');
    if (period.status !== 'CLOSED') throw new ConflictError('This period is open.', { reason: 'ERP_PERIOD_NOT_CLOSED' });
    if (period.version !== periodVersion) throw erpStaleVersion('period', { id: period.id, periodCode, status: period.status, version: period.version });
    const later = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, status: 'CLOSED', startsOn: { gt: period.startsOn } }, orderBy: { startsOn: 'desc' }, select: { periodCode: true },
    });
    if (later) throw new ConflictError('A later period is closed. Reopen the latest closed period first.', { reason: 'ERP_PERIOD_LATER_CLOSED', latest: later.periodCode });
    return period;
}

/** Ask to reopen a closed month. */
export async function requestErpPeriodReopening(
    ctx: RequestContext, input: { bookId: string; periodCode: string; periodVersion: number; requestCode: string; evidenceReference: string; commandId: string },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpPeriodReopening', input.bookId);
    const { bookId } = input;
    const commandId = assertErpCommandId(input.commandId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const periodVersion = assertVersion(input.periodVersion);
    const requestCode = oneOf(input.requestCode, ERP_REOPENING_CODES, 'requestCode');
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const commandHash = erpFingerprint({ bookId, periodCode, periodVersion, requestCode, evidenceReference, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const before = await db.erpPeriodReopening.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: reopeningSelect });
        if (before) {
            if (before.commandHash !== commandHash) commandReused();
            return { ...reopeningView(before), replayed: true };
        }
        const period = await assertReopenableInTx(db, ctx, bookId, periodCode, periodVersion);
        const waiting = await db.erpPeriodReopening.findFirst({ where: { tenantId: ctx.tenantId, periodId: period.id, reopeningStatus: 'REQUESTED' }, select: { id: true } });
        if (waiting) throw new ConflictError('A request to reopen this period waits for a decision.', { reason: 'ERP_REOPENING_WAITING', reopeningId: waiting.id });
        const run = await db.erpCloseRun.findFirst({ where: { tenantId: ctx.tenantId, periodId: period.id, closeStatus: 'LOCKED' }, select: { id: true } });
        const row = await db.erpPeriodReopening.create({
            data: {
                tenantId: ctx.tenantId, bookId, periodId: period.id, periodCode, periodVersion, closeRunId: run?.id ?? null, requestCode, evidenceReference,
                requestedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: reopeningSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PERIOD_REOPENING_REQUESTED', entityType: 'ErpPeriodReopening', entityId: row.id, detailsJson: reopeningAudit('erp_period_reopening_requested', row),
        });
        return { ...reopeningView(row), replayed: false };
    });
}

async function closeRequestInTx(db: PrismaTx, ctx: RequestContext, row: ReopeningRow, target: 'REJECTED' | 'WITHDRAWN', closedCode: string) {
    const closed = await db.erpPeriodReopening.update({
        where: { id: row.id }, data: { reopeningStatus: target, closedCode, decidedByUserId: ctx.userId, decidedAt: new Date(), version: row.version + 1 }, select: reopeningSelect,
    });
    await logEvent(db, ctx, {
        action: target === 'REJECTED' ? 'ERP_PERIOD_REOPENING_REJECTED' : 'ERP_PERIOD_REOPENING_WITHDRAWN', entityType: 'ErpPeriodReopening', entityId: row.id,
        detailsJson: reopeningAudit(target === 'REJECTED' ? 'erp_period_reopening_rejected' : 'erp_period_reopening_withdrawn', closed, { closedCode }),
    });
    return { ...reopeningView(closed), replayed: false };
}

/** Open the month again and tell everything made from it. The caller holds the book's lock. */
async function reopenInTx(db: PrismaTx, ctx: RequestContext, row: ReopeningRow, approvedAlone: boolean, now: Date) {
    const { bookId, periodCode } = row;
    const period = await assertReopenableInTx(db, ctx, bookId, periodCode, row.periodVersion);
    const kept = await frozenPackagesInTx(db, ctx.tenantId, bookId, periodCode);
    const packagesInvalidated = await invalidateDraftsInTx(db, ctx, bookId, { periodCode }, now);
    const statements = await invalidateStatementsInTx(db, ctx, bookId, { periodCode, why: 'PERIOD_REOPENED', reopeningId: row.id }, now);
    const filesToCheck = (await acceptedMonthlyFilesInTx(db, ctx.tenantId, bookId, [periodCode])).map((f) => ({ id: f.id, filingService: f.filingService }));
    const effects: ReopeningEffects = {
        packagesInvalidated,
        packagesToCorrect: kept.map((p) => ({ id: p.id, taxService: p.taxService, packageStatus: p.packageStatus })),
        statementsInvalidated: statements.invalidated, statementsToCorrect: statements.toCorrect, filesToCheck,
    };
    const approved = await db.erpPeriodReopening.update({
        where: { id: row.id },
        data: { reopeningStatus: 'APPROVED', effectsJson: asJson(effects), decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, version: row.version + 1 },
        select: reopeningSelect,
    });
    await db.erpFiscalPeriod.update({ where: { id: period.id }, data: { status: 'OPEN', version: period.version + 1, closedAt: null, closedByUserId: null } });
    if (row.closeRunId) {
        await db.erpCloseRun.update({
            where: { id: row.closeRunId },
            data: { closeStatus: 'REOPENED', closedCode: row.requestCode, closedByUserId: ctx.userId, closedAt: now, version: { increment: 1 } },
        });
    }
    await logEvent(db, ctx, {
        action: 'ERP_PERIOD_REOPENED', entityType: 'ErpPeriodReopening', entityId: row.id,
        detailsJson: reopeningAudit('erp_period_reopened', approved, {
            requestedByUserId: row.requestedByUserId, approvedAlone, packagesInvalidated, packagesToCorrect: kept.map((p) => p.id),
            statementsInvalidated: statements.invalidated, statementsToCorrect: statements.toCorrect, filesToCheck: filesToCheck.map((f) => f.id),
        }),
    });
    return { ...reopeningView(approved), replayed: false };
}

/** Approve or refuse a request to reopen. The person who asked decides it only where the book's owner allows it. */
export async function decideErpPeriodReopening(
    ctx: RequestContext, bookId: string, reopeningId: string, input: { decision: 'APPROVE' | 'REJECT'; rejectionCode?: string; expectedVersion: number },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpPeriodReopening', reopeningId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const approve = oneOf(input.decision, ['APPROVE', 'REJECT'] as const, 'decision') === 'APPROVE';
    const rejectionCode = approve ? null : oneOf(input.rejectionCode, ERP_REOPENING_REJECTION_CODES, 'rejectionCode');
    const target = approve ? 'APPROVED' : 'REJECTED';
    const result = await runInTenantContext(ctx, async (db) => {
        await readReopeningInTx(db, ctx, bookId, reopeningId);
        await lockTaxBook(db, bookId);
        const row = await readReopeningInTx(db, ctx, bookId, reopeningId);
        if (row.reopeningStatus === target && row.version === expectedVersion + 1 && row.decidedByUserId === ctx.userId) return { ...reopeningView(row), replayed: true };
        if (row.reopeningStatus !== 'REQUESTED') throw new ConflictError('This request was already decided.', { reason: 'ERP_REOPENING_STATE', reopeningStatus: row.reopeningStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('request', reopeningView(row));
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, row.requestedByUserId);
        if (approvedAlone === null) return { selfApproval: true as const };
        return rejectionCode ? closeRequestInTx(db, ctx, row, 'REJECTED', rejectionCode) : reopenInTx(db, ctx, row, approvedAlone, new Date());
    });
    if ('selfApproval' in result) {
        await recordErpDenial(ctx, 'ErpPeriodReopening', reopeningId, 'ERP_REOPENING_SELF_APPROVAL');
        throw forbidden('Somebody other than the person who asked decides on the reopening.', { reason: 'ERP_REOPENING_SELF_APPROVAL' });
    }
    return result;
}

export async function withdrawErpPeriodReopening(ctx: RequestContext, bookId: string, reopeningId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpPeriodReopening', reopeningId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const result = await runInTenantContext(ctx, async (db) => {
        await readReopeningInTx(db, ctx, bookId, reopeningId);
        await lockTaxBook(db, bookId);
        const row = await readReopeningInTx(db, ctx, bookId, reopeningId);
        if (row.requestedByUserId !== ctx.userId) return { notYours: true as const };
        if (row.reopeningStatus === 'WITHDRAWN' && row.version === expectedVersion + 1) return { ...reopeningView(row), replayed: true };
        if (row.reopeningStatus !== 'REQUESTED') throw new ConflictError('This request was already decided.', { reason: 'ERP_REOPENING_STATE', reopeningStatus: row.reopeningStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('request', reopeningView(row));
        return closeRequestInTx(db, ctx, row, 'WITHDRAWN', 'WITHDRAWN');
    });
    if ('notYours' in result) {
        await recordErpDenial(ctx, 'ErpPeriodReopening', reopeningId, 'ERP_REOPENING_NOT_REQUESTER');
        throw forbidden('Only the person who asked withdraws the request.', { reason: 'ERP_REOPENING_NOT_REQUESTER' });
    }
    return result;
}

export async function listErpPeriodReopenings(ctx: RequestContext, bookId: string, query: { periodCode?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpPeriodReopening', bookId);
    if (query.periodCode !== undefined && !isPeriodCode(query.periodCode)) throw badRequest('A period is written YYYY-MM.', { reason: 'ERP_FIELD_INVALID', field: 'periodCode' });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const take = erpPageSize(query.limit);
        const rows = await db.erpPeriodReopening.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.periodCode ? { periodCode: query.periodCode } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, select: reopeningSelect,
        });
        return { reopenings: rows.slice(0, take).map(reopeningView), truncated: rows.length > take };
    });
}
