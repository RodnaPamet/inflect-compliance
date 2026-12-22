/**
 * What the Analytics page reads on the server (Islestone module A22c;
 * Islestone's `analytics-pages.server.ts`, sub-phase 3.6a, same licensor): the
 * request context (`getTenantCtx`: membership, the workspace MFA gate and the
 * module gate the API asks), today in the workspace calendar's zone, and the
 * work-item view configuration its filters offer. The analytics key is asked
 * first, so a reader without `pm_analytics.view` gets a 404 (audited) before
 * anything else is read.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getAnalyticsToday } from '@/app-layer/usecases/pm/analytics';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

export async function analyticsPageContext(tenantSlug: string): Promise<{ config: WorkItemViewConfig; affordances: WorkItemAffordances; today: string; timeZone: string }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const { today, timeZone } = await getAnalyticsToday(ctx);
        return { config: await getPmWorkItemViewConfig(ctx, {}), affordances: workItemAffordances(ctx), today, timeZone };
    });
}
