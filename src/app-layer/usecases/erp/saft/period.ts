/**
 * The month or the year a SAF-T file covers, and why it may not be exported
 * yet (Inflect Business P19). Only closed books go into a file: a month whose
 * figures can still move would tie to nothing.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { periodBounds } from '@/lib/erp/books';
import { previousPeriodOf } from '@/lib/erp/saft/months';
import type { FrozenClose } from '@/lib/erp/close/snapshot';
import { readProvisionalCloseInTx } from '../close/snapshot';
import { escapeLike } from '@/lib/db/like-text';

/** The frozen figures a file is compared with. No run: nothing was ever posted up to that month. */
export interface SaftClose {
    readonly runId: string | null;
    readonly snapshotNo: number;
    readonly frozenHash: string;
    readonly frozen: Pick<FrozenClose, 'trialBalance'>;
}

export interface SaftMonth {
    readonly label: string;
    readonly year: number;
    readonly month: number;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly close: SaftClose;
    /** The month before, for the balances this one opened with. Null when it was never closed here. */
    readonly before: SaftClose | null;
}

const NOTHING_POSTED: SaftClose = { runId: null, snapshotNo: 0, frozenHash: '', frozen: { trialBalance: [] } };

async function lockedClose(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftClose | null> {
    const close = await readProvisionalCloseInTx(db, tenantId, bookId, label);
    if (close) return close.closeStatus === 'LOCKED' ? close : null;
    return emptyMonthClose(db, tenantId, bookId, label);
}

/**
 * A month without entries is closed without a close run and never gets one,
 * yet its file is owed all the same. Its balances are those of the last locked
 * month, and only while nothing at all was posted since: a month closed with
 * entries but no frozen figures has nothing to be compared with.
 */
async function emptyMonthClose(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftClose | null> {
    const closed = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId, periodCode: label, status: 'CLOSED' }, select: { endsOn: true } });
    if (!closed) return null;
    const last = await db.erpCloseRun.findFirst({
        where: { tenantId, bookId, periodCode: { lt: label }, closeStatus: 'LOCKED' }, orderBy: { periodCode: 'desc' }, select: { periodCode: true },
    });
    const since = last && new Date(`${periodBounds(last.periodCode).endsOn}T00:00:00Z`);
    const posted = await db.erpJournal.findFirst({
        where: { tenantId, bookId, status: 'POSTED', entryDate: { lte: closed.endsOn, ...(since && { gt: since }) } }, select: { id: true },
    });
    if (posted) return null;
    return last ? readProvisionalCloseInTx(db, tenantId, bookId, last.periodCode) : NOTHING_POSTED;
}

/** Null while the month is not locked. */
export async function findSaftMonthInTx(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftMonth | null> {
    const close = await lockedClose(db, tenantId, bookId, label);
    if (!close) return null;
    const { startsOn, endsOn } = periodBounds(label);
    return {
        label, year: Number(label.slice(0, 4)), month: Number(label.slice(5)), startsOn, endsOn, close,
        before: await lockedClose(db, tenantId, bookId, previousPeriodOf(label)),
    };
}

export async function requireSaftMonthInTx(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftMonth> {
    const month = await findSaftMonthInTx(db, tenantId, bookId, label);
    if (!month) throw new ConflictError('Lock the month in its close before preparing this file.', { reason: 'ERP_SAFT_PERIOD_NOT_LOCKED', periodCode: label });
    return month;
}

export interface SaftYear {
    readonly label: string;
    readonly startsOn: string;
    readonly endsOn: string;
    readonly december: SaftMonth;
}

/** Every month of the year the company keeps here is closed, and December is locked. */
export async function findSaftYearInTx(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftYear | null> {
    const open = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId, periodCode: { startsWith: escapeLike(`${label}-`) }, status: { not: 'CLOSED' } }, select: { id: true } });
    const december = open ? null : await findSaftMonthInTx(db, tenantId, bookId, `${label}-12`);
    return december && { label, startsOn: `${label}-01-01`, endsOn: `${label}-12-31`, december };
}

export async function requireSaftYearInTx(db: PrismaTx, tenantId: string, bookId: string, label: string): Promise<SaftYear> {
    const year = await findSaftYearInTx(db, tenantId, bookId, label);
    if (!year) throw new ConflictError('Close every month of the year before preparing this file.', { reason: 'ERP_SAFT_PERIOD_NOT_LOCKED', periodCode: `${label}-12` });
    return year;
}
