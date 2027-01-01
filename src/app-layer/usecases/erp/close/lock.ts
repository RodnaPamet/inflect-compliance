/**
 * Freezing and locking a month (Inflect Business P18.2). A freeze keeps what
 * the books and every source say, so statements and tax can be prepared while
 * corrections still arrive; it stops no posting. The lock is another person's
 * act: every source is read again under the book's lock, and a single one
 * that moved or does not agree refuses it.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import type { CloseBlocker } from '@/lib/erp/close/contract';
import { closeDifferences, type CloseDifference, type FrozenClose } from '@/lib/erp/close/snapshot';
import { assertErp, assertErpPerson, erpStaleVersion, recordErpDenial } from '../policy';
import { asJson, lockTaxBook } from '../tax-support';
import { invalidateStatementsInTx } from '../statements/invalidate';
import { CLOSE_TX, refreshCloseRunInTx, type RefreshedClose } from './items';
import { closeRunDetailInTx } from './runs';
import { leavingOpen } from './stock-costed';
import { assertVersion, assertWorking, closeAudit, closeRunView, readCloseRunInTx, type CloseRunRow } from './support';
import { approvedAloneInTx } from './approver';

const snapshotSelect = { snapshotNo: true, frozenJson: true, frozenHash: true, differencesJson: true, frozenByUserId: true, createdAt: true } as const;

async function latestSnapshotOfRun(db: PrismaTx, runId: string) {
    return db.erpCloseSnapshot.findFirst({ where: { closeRunId: runId }, orderBy: { snapshotNo: 'desc' }, select: snapshotSelect });
}

/** The snapshot a new freeze is compared with: this run's last, else the last of the run it follows. */
async function previousSnapshot(db: PrismaTx, run: CloseRunRow) {
    return (await latestSnapshotOfRun(db, run.id)) ?? (run.supersedesRunId ? await latestSnapshotOfRun(db, run.supersedesRunId) : null);
}

/**
 * Freeze the month as it stands. Sources that do not agree yet are named in
 * the snapshot, not hidden. Freezing the same figures again keeps the
 * snapshot there is.
 */
export async function freezeErpCloseRun(ctx: RequestContext, bookId: string, runId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCloseRun', runId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const result = await runInTenantContext(ctx, async (db) => {
        await readCloseRunInTx(db, ctx, bookId, runId);
        await lockTaxBook(db, bookId);
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        if (run.closeStatus === 'PROVISIONAL' && run.version === expectedVersion + 1 && run.frozenByUserId === ctx.userId) {
            return { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), replayed: true, unchanged: false };
        }
        assertWorking(run);
        if (run.version !== expectedVersion) throw erpStaleVersion('close', closeRunView(run));
        const now = new Date();
        const refreshed = await refreshCloseRunInTx(db, ctx, run, now);
        if (run.frozenHash === refreshed.hash) return { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), replayed: false, unchanged: true };
        const before = await previousSnapshot(db, run);
        const differences = before ? closeDifferences(before.frozenJson as unknown as FrozenClose, refreshed.content) : [];
        const snapshotNo = (run.snapshotNo ?? 0) + 1;
        await db.erpCloseSnapshot.create({
            data: {
                tenantId: ctx.tenantId, closeRunId: run.id, snapshotNo, frozenJson: asJson(refreshed.content), frozenHash: refreshed.hash,
                differencesJson: asJson(differences), frozenByUserId: ctx.userId as string,
            },
        });
        await db.erpCloseRun.update({
            where: { id: run.id },
            data: { closeStatus: 'PROVISIONAL', snapshotNo, frozenHash: refreshed.hash, frozenAt: now, frozenByUserId: ctx.userId, version: run.version + 1 },
        });
        if (before && before.frozenHash !== refreshed.hash) {
            await invalidateStatementsInTx(db, ctx, bookId, { periodCode: run.periodCode, why: 'SOURCE_CHANGED' }, now);
        }
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_FROZEN', entityType: 'ErpCloseRun', entityId: run.id,
            detailsJson: closeAudit('erp_close_frozen', run, {
                snapshotNo, frozenHash: refreshed.hash, unresolved: refreshed.content.unresolved, differenceCount: differences.length,
            }),
        });
        return { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), replayed: false, unchanged: false };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    return result;
}

export interface CloseHold {
    readonly itemCode: string;
    readonly itemStatus: string;
    readonly agrees: boolean;
    readonly blockers: readonly CloseBlocker[];
}

/** Every line that keeps the month from locking. */
function holdsOf(refreshed: RefreshedClose): CloseHold[] {
    return refreshed.items.flatMap((i) => {
        const reading = refreshed.readings.byCode.get(i.itemCode);
        const clear = i.itemStatus === 'NOT_APPLICABLE' ? reading?.applies === false : i.itemStatus === 'SIGNED' && reading?.agrees === true;
        return clear ? [] : [{ itemCode: i.itemCode, itemStatus: i.itemStatus, agrees: reading?.agrees ?? false, blockers: reading?.blockers ?? [] }];
    });
}

/**
 * Lock the month: its period closes with it. What went stale is recorded
 * even when the lock is refused, so nobody signs over a change unseen.
 */
export async function lockErpCloseRun(ctx: RequestContext, bookId: string, runId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCloseRun', runId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const outcome = await runInTenantContext(ctx, async (db) => {
        await readCloseRunInTx(db, ctx, bookId, runId);
        await lockTaxBook(db, bookId);
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        if (run.closeStatus === 'LOCKED' && run.version === expectedVersion + 1 && run.lockedByUserId === ctx.userId) {
            return { locked: { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), replayed: true } };
        }
        assertWorking(run);
        if (run.version !== expectedVersion) throw erpStaleVersion('close', closeRunView(run));
        if (run.closeStatus !== 'PROVISIONAL') throw new ConflictError('Freeze the month before it is locked.', { reason: 'ERP_CLOSE_NOT_FROZEN' });
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, run.frozenByUserId);
        if (approvedAlone === null) return { selfApproval: true as const };
        const period = await db.erpFiscalPeriod.findFirst({
            where: { id: run.periodId, tenantId: ctx.tenantId, bookId }, select: { id: true, version: true, startsOn: true, status: true },
        });
        if (!period) throw notFound('Period not found.');
        if (period.status !== 'OPEN') throw new ConflictError('This period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
        const openEarlier = await db.erpFiscalPeriod.count({ where: { tenantId: ctx.tenantId, bookId, status: 'OPEN', startsOn: { lt: period.startsOn } } });
        if (openEarlier > 0) throw new ConflictError('Close the earlier periods first.', { reason: 'ERP_PERIOD_EARLIER_OPEN' });

        const now = new Date();
        const refreshed = await refreshCloseRunInTx(db, ctx, run, now);
        const holds = holdsOf(refreshed);
        const frozenMoved = refreshed.hash !== run.frozenHash;
        if (holds.length > 0 || frozenMoved) {
            await logEvent(db, ctx, {
                action: 'ERP_CLOSE_LOCK_REFUSED', entityType: 'ErpCloseRun', entityId: run.id,
                detailsJson: closeAudit('erp_close_lock_refused', run, { itemCodes: holds.map((h) => h.itemCode), staleItems: refreshed.staled, frozenMoved }),
            });
            return { refused: { holds, frozenMoved, staleItems: refreshed.staled } };
        }
        await db.erpCloseRun.update({
            where: { id: run.id },
            data: { closeStatus: 'LOCKED', lockedByUserId: ctx.userId, approvedAlone, lockedAt: now, lockedPeriodVersion: period.version + 1, version: run.version + 1 },
        });
        await leavingOpen(() => db.erpFiscalPeriod.update({ where: { id: period.id }, data: { status: 'CLOSED', version: period.version + 1, closedAt: now, closedByUserId: ctx.userId } }));
        await logEvent(db, ctx, {
            action: 'ERP_CLOSE_LOCKED', entityType: 'ErpCloseRun', entityId: run.id,
            detailsJson: closeAudit('erp_close_locked', run, { snapshotNo: run.snapshotNo, frozenHash: run.frozenHash, periodVersion: period.version + 1, approvedAlone }),
        });
        await logEvent(db, ctx, {
            action: 'ERP_PERIOD_CLOSED', entityType: 'ErpFiscalPeriod', entityId: period.id,
            detailsJson: closeAudit('erp_period_closed', run, { closeRunId: run.id }),
        });
        return { locked: { ...(await closeRunDetailInTx(db, ctx, bookId, runId)), replayed: false } };
    }, CLOSE_TX);
    await moduleTasksChanged(ctx);
    if ('selfApproval' in outcome) {
        await recordErpDenial(ctx, 'ErpCloseRun', runId, 'ERP_CLOSE_SELF_APPROVAL');
        throw forbidden('Somebody other than the person who froze the month locks it.', { reason: 'ERP_CLOSE_SELF_APPROVAL' });
    }
    if ('refused' in outcome) {
        throw new ConflictError('The month cannot lock: a source changed, is not signed or does not agree.', { reason: 'ERP_CLOSE_NOT_CURRENT', ...outcome.refused });
    }
    return outcome.locked;
}

/** One frozen snapshot with what changed since the one before it. */
export async function getErpCloseSnapshot(ctx: RequestContext, bookId: string, runId: string, snapshotNo: number) {
    await assertErp(ctx, 'view', 'ErpCloseRun', runId);
    return runInTenantContext(ctx, async (db) => {
        const run = await readCloseRunInTx(db, ctx, bookId, runId);
        const row = Number.isSafeInteger(snapshotNo) ? await db.erpCloseSnapshot.findFirst({ where: { closeRunId: run.id, snapshotNo }, select: snapshotSelect }) : null;
        if (!row) throw notFound('Snapshot not found.');
        return {
            runId: run.id, periodCode: run.periodCode, revision: run.revision, snapshotNo: row.snapshotNo, frozenHash: row.frozenHash, frozenByUserId: row.frozenByUserId,
            createdAt: row.createdAt, frozen: row.frozenJson as unknown as FrozenClose, differences: row.differencesJson as unknown as CloseDifference[],
        };
    }, CLOSE_TX);
}
