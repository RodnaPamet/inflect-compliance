/**
 * What a PM project's Status page reads on the server (Islestone module 7.4a):
 * the request context (`getTenantCtx`, the gates the API asks), the project by
 * its key, and today in the workspace calendar's zone (the Analytics page's
 * window ends on it too). The figures
 * are the page's own read. `reportsPath` leads to the project's status reports
 * (7.4b), for a reader who may read them. The analytics key is asked first, so a viewer
 * without `pm_analytics.view`, an unknown project and an invisible one are
 * each a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { mayReadStatusReports } from '@/app-layer/policies/pm/status-report';
import { getAnalyticsToday } from '@/app-layer/usecases/pm/analytics';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import { statusReportsPath } from '@/lib/pm/status/report-types';

import { orNotFound } from './work-item-pages.server';

export async function projectStatusPageContext(tenantSlug: string, keyPrefix: string): Promise<{ project: { id: string; name: string; isPrivate: boolean; archived: boolean }; today: string; reportsPath?: string }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const { today } = await getAnalyticsToday(ctx);
        const found = (await getPmWorkItemViewConfig(ctx)).projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
        if (!found) throw notFound('Project not found');
        return { project: { id: found.id, name: found.name, isPrivate: found.isPrivate === true, archived: Boolean(found.archived) }, today, ...(mayReadStatusReports(ctx) ? { reportsPath: statusReportsPath(found.keyPrefix) } : {}) };
    });
}
