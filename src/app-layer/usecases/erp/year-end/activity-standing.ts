/**
 * What the corporate tax return, the statements and the year-end list ask of
 * a year's activity report, and what a changed year does to it (Inflect
 * Business P35.1).
 *
 * A worksheet rests on one approved statement set. When that set is taken
 * back or replaced, an unfiled worksheet is sent back, and a filed report is
 * kept with its number and marked: a person files a correction, or says why
 * the filed one still stands.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { dateAsDay } from '@/lib/erp/books';
import { statedNoActivity } from '@/lib/erp/stored-json';

export const OPEN_ACTIVITY_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] as const;

export interface ActivityStanding {
    readonly reportId: string;
    readonly incomingNumber: string;
    readonly filedOn: string;
    /** The statements moved after it was filed, and nobody corrected it or said that it stands. */
    readonly toCorrect: boolean;
}

/** The year's filed report, or null while no number is recorded. */
export async function readActivityStandingInTx(db: PrismaTx, tenantId: string, bookId: string, fiscalYear: number): Promise<ActivityStanding | null> {
    const row = await db.erpActivityReport.findFirst({
        where: { tenantId, bookId, fiscalYear, reportStatus: 'FILED' }, select: { id: true, incomingNumber: true, filedOn: true, correctionRequiredAt: true, keptAt: true },
    });
    if (!row || row.incomingNumber === null || row.filedOn === null) return null;
    return { reportId: row.id, incomingNumber: row.incomingNumber, filedOn: dateAsDay(row.filedOn), toCorrect: row.correctionRequiredAt !== null && row.keptAt === null };
}

/** What the list of deadlines says of a year's report: null where nothing here answers, so a person does. */
export async function activityDutyInTx(
    db: PrismaTx, tenantId: string, bookId: string, fiscalYear: number,
): Promise<{ readonly standing: 'DONE' | 'OPEN' | 'NOT_OWED'; readonly reference: string | null; readonly filedOn: string | null; readonly toCorrect: boolean } | null> {
    const filed = await readActivityStandingInTx(db, tenantId, bookId, fiscalYear);
    if (filed) return { standing: 'DONE', reference: filed.incomingNumber, filedOn: filed.filedOn, toCorrect: filed.toCorrect };
    const nothing = { reference: null, filedOn: null, toCorrect: false };
    const open = await db.erpActivityReport.count({ where: { tenantId, bookId, fiscalYear, reportStatus: { in: [...OPEN_ACTIVITY_STATUSES] } } });
    if (open > 0) return { standing: 'OPEN', ...nothing };
    const cit = await db.erpCitYear.findUnique({ where: { tenantId_bookId_taxYear: { tenantId, bookId, taxYear: fiscalYear } }, select: { citFactsJson: true } });
    return statedNoActivity(cit?.citFactsJson) ? { standing: 'NOT_OWED', ...nothing } : null;
}

/** The caller holds the book's lock. */
export async function activityReportsMovedInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYears: readonly number[], why: 'STATEMENTS_TAKEN_BACK' | 'STATEMENTS_CORRECTED', now: Date,
): Promise<void> {
    if (fiscalYears.length === 0) return;
    const rows = await db.erpActivityReport.findMany({
        where: { tenantId: ctx.tenantId, bookId, fiscalYear: { in: [...new Set(fiscalYears)] }, reportStatus: { in: [...OPEN_ACTIVITY_STATUSES, 'FILED'] } },
        select: { id: true, fiscalYear: true, revision: true, reportStatus: true, version: true, correctionRequiredAt: true, keptAt: true },
        orderBy: [{ fiscalYear: 'asc' }, { revision: 'asc' }], take: 2 * fiscalYears.length + 2,
    });
    for (const r of rows) {
        const filed = r.reportStatus === 'FILED';
        // Marked already and not kept since: the first reason stands until it is answered.
        if (filed && r.correctionRequiredAt !== null && r.keptAt === null) continue;
        await db.erpActivityReport.updateMany({
            where: { id: r.id, tenantId: ctx.tenantId, version: r.version },
            data: filed
                ? { correctionRequiredAt: now, keptCode: null, keptByUserId: null, keptAt: null, version: r.version + 1 }
                : { reportStatus: 'INVALIDATED', closedCode: why, closedByUserId: ctx.userId ?? null, closedAt: now, version: r.version + 1 },
        });
        await logEvent(db, ctx, {
            action: filed ? 'ERP_ACTIVITY_REPORT_TO_CORRECT' : 'ERP_ACTIVITY_REPORT_INVALIDATED', entityType: 'ErpActivityReport', entityId: r.id,
            detailsJson: { category: 'custom', event: filed ? 'erp_activity_report_to_correct' : 'erp_activity_report_invalidated', bookId, fiscalYear: r.fiscalYear, revision: r.revision, why },
        });
    }
}
