/** What the usecases of a close share (Inflect Business P18.2): the run they work on, its columns and its audit rows. */
import type { AuditEventDetails } from '@/app-layer/events/audit';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { isCalendarDay } from '@/lib/erp/books';
import { lockTaxBook } from '../tax-support';
import { isErpRecordId } from '../policy';

export const closeRunSelect = {
    id: true, bookId: true, periodId: true, periodCode: true, revision: true, currency: true, yearEnd: true, closeStatus: true, snapshotNo: true,
    frozenHash: true, frozenAt: true, frozenByUserId: true, startedByUserId: true, lockedByUserId: true, approvedAlone: true, lockedAt: true, lockedPeriodVersion: true,
    supersedesRunId: true, closedCode: true, closedAt: true, closedByUserId: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpCloseRunSelect;
export type CloseRunRow = Prisma.ErpCloseRunGetPayload<{ select: typeof closeRunSelect }>;

export function closeRunView(run: CloseRunRow) {
    const { commandHash: _hash, ...rest } = run;
    return rest;
}

/** The run of the named book, or a 404. */
export async function readCloseRunInTx(db: PrismaTx, ctx: RequestContext, bookId: string, runId: string): Promise<CloseRunRow> {
    const run = isErpRecordId(bookId) && isErpRecordId(runId)
        ? await db.erpCloseRun.findFirst({ where: { id: runId, bookId, tenantId: ctx.tenantId }, select: closeRunSelect })
        : null;
    if (!run) throw notFound('Close run not found.');
    return run;
}

/** The run again under the book's lock, refused unless it still takes work. */
export async function lockWorkingRunInTx(db: PrismaTx, ctx: RequestContext, bookId: string, runId: string): Promise<CloseRunRow> {
    await readCloseRunInTx(db, ctx, bookId, runId);
    await lockTaxBook(db, bookId);
    const run = await readCloseRunInTx(db, ctx, bookId, runId);
    assertWorking(run);
    return run;
}

export function assertWorking(run: { readonly closeStatus: string }): void {
    if (run.closeStatus !== 'OPEN' && run.closeStatus !== 'PROVISIONAL') {
        throw new ConflictError('This close is finished. Reopen the month to change it.', { reason: 'ERP_CLOSE_RUN_FINISHED', closeStatus: run.closeStatus });
    }
}

/** The month's run that still takes work, if there is one. */
export async function workingRunOfPeriodInTx(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string): Promise<CloseRunRow | null> {
    return db.erpCloseRun.findFirst({
        where: { tenantId: ctx.tenantId, bookId, periodCode, closeStatus: { in: ['OPEN', 'PROVISIONAL'] } }, select: closeRunSelect,
    });
}

export function assertVersion(value: unknown): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw badRequest('Name the version that was read.', { reason: 'ERP_FIELD_INVALID', field: 'expectedVersion' });
    return value as number;
}

export function cleanDay(value: unknown, field: string): string {
    if (!isCalendarDay(value)) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

export function commandReused(): never {
    throw new ConflictError('That command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
}

export function closeAudit(event: string, run: Pick<CloseRunRow, 'bookId' | 'periodCode' | 'revision'>, more: Record<string, unknown> = {}): AuditEventDetails {
    return { category: 'custom', event, bookId: run.bookId, periodCode: run.periodCode, revision: run.revision, ...more };
}
