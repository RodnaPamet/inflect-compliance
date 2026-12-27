/** Shared readings of the filing usecases (Inflect Business P19). */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import { datasetKindOf, filingPeriodBounds, type ErpDatasetKind, type ErpPacketService, type ErpScopeDecision } from '@/lib/erp/filing/contract';

export function cleanFilingPeriod(service: ErpPacketService, value: unknown): { periodLabel: string; datasetKind: ErpDatasetKind } {
    const datasetKind = datasetKindOf(service, value);
    if (!datasetKind) throw badRequest('This service has no such period.', { reason: 'ERP_FIELD_INVALID', field: 'periodLabel' });
    return { periodLabel: value as string, datasetKind };
}

/** What people approved about a period: the newest approved decision covering its first day, or null. */
export async function scopeInForceInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, service: ErpPacketService, periodLabel: string,
): Promise<{ id: string; revision: number; scopeDecision: ErpScopeDecision } | null> {
    const first = dayAsDate(filingPeriodBounds(periodLabel).startsOn);
    const row = await db.erpFilingScope.findFirst({
        where: {
            tenantId: ctx.tenantId, bookId, filingService: service, scopeStatus: 'APPROVED', effectiveFrom: { lte: first },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: first } }],
        },
        orderBy: { revision: 'desc' }, select: { id: true, revision: true, scopeDecision: true },
    });
    return row ? { ...row, scopeDecision: row.scopeDecision as ErpScopeDecision } : null;
}

/** Whether one person may do both steps in this book. Read under the book's lock. */
export async function filingOnePersonAllowedInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<boolean> {
    const newest = await db.erpFilingApproverSetting.findFirst({
        where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'desc' }, select: { secondApprover: true },
    });
    return newest?.secondApprover === false;
}
