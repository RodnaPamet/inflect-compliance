/**
 * A year's closes as the statements read them (Inflect Business P18.2).
 *
 * A locked month is current: its period takes no posting, and the lock read
 * every source again. A provisional month is current while its snapshot still
 * says what the ledger and the sources say now, so it is read again here.
 */
import type { PrismaTx } from '@/lib/db-context';
import { closeSnapshotIsCurrentInTx } from './snapshot';

export interface MonthClose {
    readonly periodCode: string;
    readonly periodStatus: 'NOT_OPENED' | 'OPEN' | 'CLOSED';
    /** The live run, when the month has one. */
    readonly runId: string | null;
    readonly closeStatus: 'OPEN' | 'PROVISIONAL' | 'LOCKED' | null;
    readonly frozenHash: string | null;
    /**
     * The snapshot still says what the sources say now. A closed month is
     * always current: with nothing posted it closes without a run.
     */
    readonly current: boolean;
    /** The ledger holds a posted entry in the month. */
    readonly hasPostings: boolean;
}

/** The twelve months of a fiscal (calendar) year, in order. */
export async function readYearClosesInTx(db: PrismaTx, tenantId: string, bookId: string, year: number): Promise<MonthClose[]> {
    const codes = Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, '0')}-${String(i + 1).padStart(2, '0')}`);
    const periods = await db.erpFiscalPeriod.findMany({
        where: { tenantId, bookId, periodCode: { in: codes } },
        select: { id: true, periodCode: true, status: true },
        take: 12,
    });
    const ids = periods.map((p) => p.id);
    const [runs, posted] = await Promise.all([
        db.erpCloseRun.findMany({
            where: { tenantId, bookId, periodCode: { in: codes }, closeStatus: { in: ['OPEN', 'PROVISIONAL', 'LOCKED'] } },
            select: { id: true, periodCode: true, closeStatus: true, frozenHash: true },
            take: 12,
        }),
        db.erpJournal.groupBy({
            by: ['periodId'], where: { tenantId, bookId, periodId: { in: ids }, status: 'POSTED' }, _count: { _all: true }, orderBy: { periodId: 'asc' },
        }),
    ]);
    const periodOf = new Map(periods.map((p) => [p.periodCode, p]));
    const runOf = new Map(runs.map((r) => [r.periodCode, r]));
    const withPostings = new Set(posted.map((g) => g.periodId));

    const out: MonthClose[] = [];
    for (const periodCode of codes) { // guardrail-allow: n+1 — at most twelve months, and only a provisional one is read again.
        const period = periodOf.get(periodCode);
        const run = runOf.get(periodCode);
        const closed = period?.status === 'CLOSED';
        const current = closed
            || (run?.closeStatus === 'PROVISIONAL' && run.frozenHash !== null
                && await closeSnapshotIsCurrentInTx(db, tenantId, bookId, periodCode, run.frozenHash));
        out.push({
            periodCode,
            periodStatus: period ? (closed ? 'CLOSED' : 'OPEN') : 'NOT_OPENED',
            runId: run?.id ?? null,
            closeStatus: run ? (run.closeStatus as 'OPEN' | 'PROVISIONAL' | 'LOCKED') : null,
            frozenHash: run?.frozenHash ?? null,
            current,
            hasPostings: period ? withPostings.has(period.id) : false,
        });
    }
    return out;
}
