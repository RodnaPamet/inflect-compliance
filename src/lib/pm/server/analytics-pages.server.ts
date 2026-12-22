/**
 * What the Analytics pages read on the server (Islestone module A22c, A23d;
 * Islestone's `analytics-pages.server.ts`, sub-phases 3.6a and 3.6d, same
 * licensor): what they offer about dashboards (`dashboardPageAffordances`), the
 * request context (`getTenantCtx`: membership, the workspace MFA gate and the
 * module gate the API asks), today in the workspace calendar's zone, and the
 * work-item view configuration a widget's filters offer. The analytics key is asked
 * first, so a reader without `pm_analytics.view` gets a 404 (audited) before
 * anything else is read.
 */
import { getTenantCtx } from '@/app-layer/context';
import { dashboardPageAffordances } from '@/app-layer/policies/pm/analytics';
import { getAnalyticsToday } from '@/app-layer/usecases/pm/analytics';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import type { DashboardPageAffordances } from '@/lib/pm/analytics/dashboard';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

export async function analyticsPageContext(tenantSlug: string): Promise<{ config: WorkItemViewConfig; affordances: WorkItemAffordances; dashboards: DashboardPageAffordances; today: string; timeZone: string }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const { today, timeZone } = await getAnalyticsToday(ctx);
        return { config: await getPmWorkItemViewConfig(ctx, {}), affordances: workItemAffordances(ctx), dashboards: dashboardPageAffordances(ctx), today, timeZone };
    });
}
