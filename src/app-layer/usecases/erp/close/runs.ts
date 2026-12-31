/**
 * A month's close run (Inflect Business P18.2): starting it, reading it,
 * reading its sources again, and signing its lines one by one. A person signs
 * only what agrees with the ledger at that moment.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { listModuleTasksInTx, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { closeItemsOf, isYearEndPeriod, type ErpCloseItemCode } from '@/lib/erp/close/codes';
import { figureMatches } from '@/lib/erp/close/contract';
import { CONFINED_ROLES } from '@/lib/roles';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion } from '../policy';
import { asJson, cleanPeriodCode, lockTaxBook, readTaxBook } from '../tax-support';
import {
    CLOSE_TX, closeItemView, openCloseItemTaskInTx, readCloseItemInTx, readCloseItemsInTx, readCloseReadingsInTx, refreshCloseRunInTx, syncCloseItemTaskInTx,
} from './items';
import { readCloseScopeInTx } from './scope';
import { frozenCloseOfInTx } from './snapshot';
import { revealPayrollReadingInTx } from './sources/payroll';
import { assertVersion, assertWorking, closeAudit, closeRunSelect, closeRunView, commandReused, lockWorkingRunInTx, readCloseRunInTx } from './support';

/** Memberships confined to a namespace of their own (`CONFINED_ROLES`) do no accounting work. */
async function assertAssignee(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { id: true },
    });
    const unknown = badRequest('The tasks go to an active member of this workspace.', { reason: 'ERP_CLOSE_ASSIGNEE_UNKNOWN' });
    if (!member) throw unknown;
    await assertSeatsInTx(db, ctx, 'ERP', [userId], unknown);
}

/** The run with its checklist, each line read now while the run still takes work. */
export async function closeRunDetailInTx(db: PrismaTx, ctx: RequestContext, bookId: string, runId: string) {
    const run = await readCloseRunInTx(db, ctx, bookId, runId);
    const items = await readCloseItemsInTx(db, run);
    const working = run.closeStatus === 'OPEN' || run.closeStatus === 'PROVISIONAL';
    const readings = working ? await readCloseReadingsInTx(db, ctx.tenantId, bookId, run.periodCode) : null;
    const now = readings ? await frozenCloseOfInTx(db, readings.scope, readings.sources) : null;
    const read = readings?.byCode.get('PAYROLL');
    const payroll = readings && read ? await revealPayrollReadingInTx(db, ctx, readings.scope, read) : null;
    const tasks = new Map<string, { id: string; assigneeUserId: string | null }>();
    for (const item of items) { // guardrail-allow: n+1 — one task a line, at most twelve lines; the shared task engine is read through its own usecase.
        const [task] = await listModuleTasksInTx(db, ctx, 'ERP', { about: { entityType: 'CLOSE_ITEM', entityId: item.id } }, { take: 1 });
        if (task) tasks.set(item.itemCode, { id: task.id, assigneeUserId: task.assigneeUserId });
    }
    const snapshots = await db.erpCloseSnapshot.findMany({
        where: { closeRunId: run.id }, orderBy: { snapshotNo: 'desc' }, take: 50,
        select: { snapshotNo: true, frozenHash: true, frozenByUserId: true, createdAt: true },
    });
    return {
        ...closeRunView(run),
        /** Whether the last freeze is still what the books and sources say. */
        frozenIsCurrent: run.frozenHash === null ? null : now === null || now.hash === run.frozenHash,
        items: items.map((i) => ({ ...closeItemView(i, i.itemCode === 'PAYROLL' && payroll ? payroll : (readings?.byCode.get(i.itemCode) ?? null)), task: tasks.get(i.itemCode) ?? null })),
        snapshots,
    };
}

export async function listErpCloseRuns(ctx: RequestContext, bookId: string, query: { periodCode?: string; limit?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpCloseRun', bookId);
    const periodCode = query.periodCode === undefined ? undefined : cleanPeriodCode(query.periodCode);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const take = erpPageSize(query.limit);
        const rows = await db.erpCloseRun.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(periodCode ? { periodCode } : {}) },
            orderBy: [{ periodCode: 'desc' }, { revision: 'desc' }], take: take + 1, select: closeRunSelect,
        });
        return { runs: rows.slice(0, take).map(closeRunView), truncated: rows.length > take };
    }, CLOSE_TX);
}

export async function getErpCloseRun(ctx: RequestContext, bookId: string, runId: string) {
    await assertErp(ctx, 'view', 'ErpCloseRun', runId);
    return runInTenantContext(ctx, (db) => closeRunDetailInTx(db, ctx, bookId, runId), CLOSE_TX);
}

/** Start a month's close. The same command answers the same run. */
export async function startErpCloseRun(ctx: RequestContext, input: { bookId: string; periodCode: string; assigneeUserId?: string; commandId: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseRun', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const periodCode = cleanPeriodCode(input.periodCode);
    const assigneeUserId = input.assigneeUserId ?? (ctx.userId as string);
    const commandHash = erpFingerprint({ bookId: input.bookId, periodCode, assigneeUserId, by: ctx.userId });
    const result = await runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpCloseRun.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: closeRunSelect });
        if (before) {
            if (before.commandHash !== commandHash) commandReused();
            return { ...(await closeRunDetailInTx(db, ctx, before.bookId, before.id)), replayed: true };
        }
        const period = await db.erpFiscalPeriod.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, periodCode }, select: { id: true, startsOn: true, status: true, currency: true },
        });
        if (!period) throw notFound('Period not found.');
        if (period.status !== 'OPEN') throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        const live = await db.erpCloseRun.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, periodCode, closeStatus: { in: ['OPEN', 'PROVISIONAL', 'LOCKED'] } }, select: { id: true },
        });
        if (live) throw new ConflictError('This month already has a close under way.', { reason: 'ERP_CLOSE_RUN_OPEN', runId: live.id });
        const openEarlier = await db.erpFiscalPeriod.count({ where: { tenantId: ctx.tenantId, bookId: book.id, status: 'OPEN', startsOn: { lt: period.startsOn } } });
        if (openEarlier > 0) throw new ConflictError('Close the earlier periods first.', { reason: 'ERP_PERIOD_EARLIER_OPEN' });
        await assertAssignee(db, ctx, assigneeUserId);
        const last = await db.erpCloseRun.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, periodCode }, orderBy: { revision: 'desc' }, select: { id: true, revision: true },
        });
        const run = await db.erpCloseRun.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, periodId: period.id, periodCode, revision: (last?.revision ?? 0) + 1, currency: period.currency,
                yearEnd: isYearEndPeriod(periodCode), startedByUserId: ctx.userId as string, supersedesRunId: last?.id ?? null, commandId, commandHash,
            },
            select: closeRunSelect,
        });
        const readings = await readCloseReadingsInTx(db, ctx.tenantId, book.id, periodCode);
        await db.erpCloseItem.createMany({
            data: closeItemsOf(periodCode).map((i) => ({
                tenantId: ctx.tenantId, closeRunId: run.id, itemCode: i.itemCode, itemKind: i.itemKind,
                itemStatus: readings.byCode.get(i.itemCode)?.applies ? 'OPEN' : 'NOT_APPLICABLE',
            })),
        });
        for (const item of await readCloseItemsInTx(db, run)) {
            if (item.itemStatus === 'OPEN') await openCloseItemTaskInTx(db, ctx, run, item, assigneeUserId);
        }
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_STARTED', entityType: 'ErpCloseRun', entityId: run.id,
            detailsJson: closeAudit('erp_close_started', run, { supersedesRunId: run.supersedesRunId }),
        });
        return { ...(await closeRunDetailInTx(db, ctx, book.id, run.id)), replayed: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

/** Read every line again and record what moved since it was signed. */
export async function refreshErpCloseRun(ctx: RequestContext, bookId: string, runId: string) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseRun', runId);
    const result = await runInTenantContext(ctx, async (db) => {
        const run = await lockWorkingRunInTx(db, ctx, bookId, runId);
        const refreshed = await refreshCloseRunInTx(db, ctx, run, new Date());
        if (refreshed.changed) {
            await logEvent(db, ctx, {
                action: 'ERP_CLOSE_REFRESHED', entityType: 'ErpCloseRun', entityId: run.id,
                detailsJson: closeAudit('erp_close_refreshed', run, { staleItems: refreshed.staled }),
            });
        }
        return { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), staleItems: refreshed.staled, statements: refreshed.statements };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

/**
 * Sign one line: the person confirms that what is read now agrees. The
 * watermark of that reading is stored, so a later change makes it stale.
 */
export async function signErpCloseItem(ctx: RequestContext, bookId: string, runId: string, itemCode: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseRun', runId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const result = await runInTenantContext(ctx, async (db) => {
        await readCloseRunInTx(db, ctx, bookId, runId);
        await lockTaxBook(db, bookId);
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        const item = (await readCloseItemsInTx(db, run)).find((i) => i.itemCode === itemCode);
        if (!item) throw notFound('This close has no such line.');
        if (item.itemStatus === 'SIGNED' && item.version === expectedVersion + 1 && item.signedByUserId === ctx.userId) {
            return { ...closeItemView(item, null), replayed: true };
        }
        assertWorking(run);
        if (item.version !== expectedVersion) throw erpStaleVersion('close line', closeItemView(item, null));
        const scope = await readCloseScopeInTx(db, ctx.tenantId, bookId, run.periodCode);
        const reading = await readCloseItemInTx(db, scope, itemCode as ErpCloseItemCode);
        if (!reading.applies) throw new ConflictError('The month holds nothing of this line, so there is nothing to sign.', { reason: 'ERP_CLOSE_ITEM_NOT_APPLICABLE' });
        if (!reading.agrees) {
            throw new ConflictError('This line does not agree with the ledger yet.', {
                reason: 'ERP_CLOSE_SOURCE_UNRESOLVED', itemCode, blockers: reading.blockers, figures: reading.figures.filter((f) => !figureMatches(f)),
            });
        }
        const now = new Date();
        await db.erpCloseItem.update({
            where: { id: item.id },
            data: {
                itemStatus: 'SIGNED', signedWatermark: reading.watermark, signedReadingJson: asJson(reading), signedByUserId: ctx.userId, signedAt: now, version: item.version + 1,
            },
        });
        await syncCloseItemTaskInTx(db, ctx, run, item, 'SIGNED', now);
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_ITEM_SIGNED', entityType: 'ErpCloseRun', entityId: run.id,
            detailsJson: closeAudit('erp_close_item_signed', run, { itemCode, watermark: reading.watermark }),
        });
        const signed = (await readCloseItemsInTx(db, run)).find((i) => i.id === item.id);
        return { ...closeItemView(signed ?? item, reading), replayed: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}
