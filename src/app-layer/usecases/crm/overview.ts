/**
 * The CRM home's counts (Inflect Business P03.2b), read with the caller's own
 * scope, so a number never counts a record the caller could not open:
 *
 * - accounts are the team's and the caller's own private ones, by status;
 * - leads are the caller's own, or every lead for a holder of
 *   `crm.team_manage`, who alone sees the review queue (open leads with no
 *   owner). For anybody else that queue is not counted at all, never shown
 *   as zero.
 *
 * Counts only; the lists and the profile read the records themselves.
 */
import type { CrmAccountStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { assertCrm, holdsCrmKey, visibleLeadWhere, visibleRecordWhere } from './policy';
import { CRM_OPEN_LEAD_STATUSES } from './leads';

export interface CrmOverview {
    accounts: Record<CrmAccountStatus, number> & { total: number };
    leads: {
        /** Open leads the caller may see (their own, or every one for a sales manager). */
        open: number;
        /** Open leads the caller owns. */
        mine: number;
        /** Open leads with no owner; null when the caller does not manage the team. */
        unassigned: number | null;
    };
}

export async function getCrmOverview(ctx: RequestContext): Promise<CrmOverview> {
    await assertCrm(ctx, 'view', 'CrmAccount');
    const managesTeam = holdsCrmKey(ctx, 'team_manage');
    const open = { status: { in: [...CRM_OPEN_LEAD_STATUSES] } };
    return runInTenantContext(ctx, async (db) => {
        const [byStatus, openLeads, mine, unassigned] = await Promise.all([
            db.crmAccount.groupBy({
                by: ['status'],
                where: { tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
                _count: { _all: true },
            }),
            db.crmLead.count({ where: { tenantId: ctx.tenantId, ...visibleLeadWhere(ctx), ...open } }),
            db.crmLead.count({ where: { tenantId: ctx.tenantId, ownerUserId: ctx.userId, ...open } }),
            managesTeam
                ? db.crmLead.count({ where: { tenantId: ctx.tenantId, ownerUserId: null, ...open } })
                : Promise.resolve(null),
        ]);
        const accounts = { PROSPECT: 0, CUSTOMER: 0, INACTIVE: 0, total: 0 };
        for (const row of byStatus) {
            accounts[row.status] = row._count._all;
            accounts.total += row._count._all;
        }
        return { accounts, leads: { open: openLeads, mine, unassigned } };
    });
}
