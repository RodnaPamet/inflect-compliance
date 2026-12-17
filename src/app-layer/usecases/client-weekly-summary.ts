/**
 * A CLIENT USER'S OWN SWITCH FOR THE MONDAY SUMMARY (Infleqt Audit 3e part 2,
 * #6240; owner decisions 75 and 76 in docs/infleqt-audit-roadmap.md).
 *
 * Every Monday a client user is emailed the requests still waiting for them,
 * when there are any. The summary is the only client email its reader can turn
 * off: the opened, returned and due emails always go. On by default, and each
 * person's own: nobody sets it for somebody else, and it is read and written
 * in the client namespace only (`GET` and `POST
 * /api/t/:slug/client/notification-settings`), behind `getClientCtx`, which
 * admits a Client in an audit-edition workspace and never an API key.
 *
 * `setClientWeeklySummary` is the column's only writer; the
 * `client-request-digest` job is its only other reader.
 */
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

export interface ClientWeeklySummaryView {
    on: boolean;
}

function assertClient(ctx: RequestContext): void {
    // No Client authority reads nothing, as the rest of the namespace does.
    if (!ctx.client) throw notFound('Membership not found');
}

export async function getClientWeeklySummary(ctx: RequestContext): Promise<ClientWeeklySummaryView> {
    assertClient(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, status: 'ACTIVE', role: { equals: 'CLIENT' } },
            select: { clientWeeklySummary: true },
        });
        if (!row) throw notFound('Membership not found');
        return { on: row.clientWeeklySummary };
    });
}

/** Turn the caller's own Monday summary on or off. */
export async function setClientWeeklySummary(ctx: RequestContext, on: boolean): Promise<ClientWeeklySummaryView> {
    assertClient(ctx);
    return runInTenantContext(ctx, async (db) => {
        const membership = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, status: 'ACTIVE', role: { equals: 'CLIENT' } },
            select: { id: true },
        });
        if (!membership) throw notFound('Membership not found');
        await db.tenantMembership.update({
            where: { id: membership.id },
            data: { clientWeeklySummary: on },
        });
        await logEvent(db, ctx, {
            action: 'CLIENT_WEEKLY_SUMMARY_CHANGED',
            entityType: 'TenantMembership',
            entityId: membership.id,
            details: `Monday summary email turned ${on ? 'on' : 'off'}`,
            detailsJson: { category: 'custom', event: 'client_weekly_summary_changed', after: { clientWeeklySummary: on } },
        });
        return { on };
    });
}
