/** What a changed source or a reopened month does to the statements made from it (Inflect Business P18.3). */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export interface StatementsAffected {
    /** Drafts and sets under approval sent back. */
    readonly invalidated: readonly string[];
    /** Approved sets kept as issued and marked for correction. */
    readonly toCorrect: readonly string[];
}

/** The caller holds the book's lock. */
export async function invalidateStatementsInTx(
    _db: PrismaTx, _ctx: RequestContext, _bookId: string,
    _change: { readonly periodCode: string; readonly why: 'SOURCE_CHANGED' | 'PERIOD_REOPENED'; readonly reopeningId?: string },
    _now = new Date(),
): Promise<StatementsAffected> {
    return { invalidated: [], toCorrect: [] };
}
