/**
 * What a changed source or a reopened month does to the statements made from
 * it (Inflect Business P18.3).
 *
 * A year's statements read every month of the year and the opening it brings
 * forward, so a change in a month reaches that year and every later one. A
 * draft, or a set waiting for approval, is sent back. An approved set is kept
 * exactly as issued and marked to be corrected: the correction is a new
 * revision, and what was signed or published stays readable.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { internal } from '@/lib/errors/types';
import { activityReportsMovedInTx } from '../year-end/activity-standing';

/** More sets than a book keeps open or approved at once. */
const SETS_MAX = 500;

export interface StatementsAffected {
    /** Drafts and sets under approval sent back. */
    readonly invalidated: readonly string[];
    /** Approved sets kept as issued and marked for correction. */
    readonly toCorrect: readonly string[];
}

/** The caller holds the book's lock. */
export async function invalidateStatementsInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string,
    change: { readonly periodCode: string; readonly why: 'SOURCE_CHANGED' | 'PERIOD_REOPENED'; readonly reopeningId?: string },
    now = new Date(),
): Promise<StatementsAffected> {
    const sets = await db.erpStatementSet.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, fiscalYear: { gte: Number(change.periodCode.slice(0, 4)) },
            setStatus: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] },
        },
        select: { id: true, version: true, fiscalYear: true, revision: true, statementBasis: true, setStatus: true, correctionRequiredAt: true },
        orderBy: [{ fiscalYear: 'asc' }, { revision: 'asc' }], take: SETS_MAX + 1,
    });
    if (sets.length > SETS_MAX) throw internal('A book has more open statement sets than one change can reach.');
    const invalidated: string[] = [];
    const toCorrect: string[] = [];
    for (const set of sets) {
        const approved = set.setStatus === 'APPROVED';
        (approved ? toCorrect : invalidated).push(set.id);
        // Marked by an earlier change: the first reason stands until it is corrected.
        if (approved && set.correctionRequiredAt) continue;
        await db.erpStatementSet.updateMany({
            where: { id: set.id, tenantId: ctx.tenantId, version: set.version },
            data: approved
                ? { correctionRequiredAt: now, correctionReopeningId: change.reopeningId ?? null, version: set.version + 1 }
                : { setStatus: 'INVALIDATED', closedCode: change.why, closedByUserId: ctx.userId ?? null, closedAt: now, version: set.version + 1 },
        });
        await logEvent(db, ctx, {
            action: approved ? 'ERP_STATEMENTS_TO_CORRECT' : 'ERP_STATEMENTS_INVALIDATED', entityType: 'ErpStatementSet', entityId: set.id,
            detailsJson: {
                category: 'custom', event: approved ? 'erp_statements_to_correct' : 'erp_statements_invalidated', bookId, fiscalYear: set.fiscalYear,
                revision: set.revision, statementBasis: set.statementBasis, periodCode: change.periodCode, why: change.why, reopeningId: change.reopeningId ?? null,
            },
        });
    }
    // The activity report of a year rests on its approved final statements.
    await activityReportsMovedInTx(
        db, ctx, bookId, sets.filter((s) => s.setStatus === 'APPROVED' && s.statementBasis === 'FINAL' && !s.correctionRequiredAt).map((s) => s.fiscalYear), 'STATEMENTS_TAKEN_BACK', now,
    );
    return { invalidated, toCorrect };
}
