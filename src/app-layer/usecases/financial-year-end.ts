/**
 * The workspace's financial year end (#6017, ISA 402).
 *
 * `Tenant.financialYearEndMonth` / `financialYearEndDay` say when the
 * workspace's financial year ends. The vendor report-coverage check
 * (`services/vendor-monitoring/report-coverage.ts`) measures a service
 * organisation's report period against it. Unset, the check says it cannot
 * measure the gap; it never assumes 31 December.
 *
 * This file is the two columns' only writer. It is gated on `admin.manage`,
 * the key of the other workspace-wide settings, at the route by
 * `requirePermission` and again here. A change writes
 * `FINANCIAL_YEAR_END_CHANGED` with both values; saving the value already
 * stored writes nothing.
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { logEvent } from '../events/audit';
import { financialYearEndOf, type FinancialYearEnd } from '@/lib/financial-year-end';
import { UpdateFinancialYearEndInput } from '../schemas/financial-year-end.schemas';

export interface WorkspaceFinancialYearEnd {
    financialYearEnd: FinancialYearEnd | null;
}

function assertCanManageFinancialYearEnd(ctx: RequestContext): void {
    if (!ctx.appPermissions.admin.manage) {
        throw forbidden('Only an Admin or Owner can change the financial year end.');
    }
}

const SELECT = { financialYearEndMonth: true, financialYearEndDay: true } as const;

/** The stored financial year end, or null when it is not set. */
export async function getFinancialYearEnd(ctx: RequestContext): Promise<WorkspaceFinancialYearEnd> {
    assertCanManageFinancialYearEnd(ctx);
    return runInTenantContext(ctx, async (db) => {
        const tenant = await db.tenant.findUnique({ where: { id: ctx.tenantId }, select: SELECT });
        if (!tenant) throw notFound('Workspace not found');
        return { financialYearEnd: financialYearEndOf(tenant.financialYearEndMonth, tenant.financialYearEndDay) };
    });
}

/** Set or clear the financial year end. Audited when it changes. */
/**
 * The year-end columns for a workspace being CREATED (Infleqt Audit 1a: an
 * audit firm opens a client with its year end). The second writer of the
 * columns, kept in this module so the rule is the setting's own: the same
 * input schema, and both or neither. A workspace created without one starts
 * with both NULL, as every workspace did before.
 */
export function financialYearEndColumnsForNewWorkspace(
    input: UpdateFinancialYearEndInput | null | undefined,
): { financialYearEndMonth: number | null; financialYearEndDay: number | null } {
    if (input == null) return { financialYearEndMonth: null, financialYearEndDay: null };
    const parsed = UpdateFinancialYearEndInput.parse(input);
    const next = financialYearEndOf(parsed.month, parsed.day);
    return { financialYearEndMonth: next?.month ?? null, financialYearEndDay: next?.day ?? null };
}

export async function setFinancialYearEnd(
    ctx: RequestContext,
    input: UpdateFinancialYearEndInput,
): Promise<WorkspaceFinancialYearEnd> {
    assertCanManageFinancialYearEnd(ctx);
    const parsed = UpdateFinancialYearEndInput.parse(input);
    const next = financialYearEndOf(parsed.month, parsed.day);
    return runInTenantContext(ctx, async (db) => {
        const before = await db.tenant.findUnique({ where: { id: ctx.tenantId }, select: SELECT });
        if (!before) throw notFound('Workspace not found');
        const previous = financialYearEndOf(before.financialYearEndMonth, before.financialYearEndDay);
        if (previous?.month === next?.month && previous?.day === next?.day) {
            return { financialYearEnd: next };
        }

        await db.tenant.update({
            where: { id: ctx.tenantId },
            data: { financialYearEndMonth: next?.month ?? null, financialYearEndDay: next?.day ?? null },
        });
        await logEvent(db, ctx, {
            action: 'FINANCIAL_YEAR_END_CHANGED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: 'Workspace financial year end changed',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Tenant',
                operation: 'updated',
                changedFields: ['financialYearEndMonth', 'financialYearEndDay'],
                before: { financialYearEnd: previous },
                after: { financialYearEnd: next },
            },
        });
        return { financialYearEnd: next };
    });
}
