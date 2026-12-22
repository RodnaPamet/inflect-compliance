/** A year's closes as the statements read them (Inflect Business P18.2). */
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';

export interface MonthClose {
    readonly periodCode: string;
    readonly periodStatus: 'NOT_OPENED' | 'OPEN' | 'CLOSED';
    /** The live run, when the month has one. */
    readonly runId: string | null;
    readonly closeStatus: 'OPEN' | 'PROVISIONAL' | 'LOCKED' | null;
    readonly frozenHash: string | null;
    /** The snapshot still says what the sources say now. */
    readonly current: boolean;
    /** The ledger holds a posted entry in the month. */
    readonly hasPostings: boolean;
}

/** The twelve months of a fiscal (calendar) year, in order. */
export async function readYearClosesInTx(_db: PrismaTx, _tenantId: string, _bookId: string, _year: number): Promise<MonthClose[]> {
    throw internal('not built');
}
