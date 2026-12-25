/**
 * What a PM project's status report pages read on the server (Islestone module
 * 7.4b): the request context, the project by its key, whether the viewer may write
 * its reports (`mayWriteStatusReports`; nobody in an archived project), and, for one
 * report's page, that the report is this project's. The reports are the pages' own
 * reads. A viewer without the keys, an unknown project and an invisible one are each
 * a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { assertCanReadStatusReports, mayWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { getStatusReport } from '@/app-layer/usecases/pm/status-report';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';

import { orNotFound } from './work-item-pages.server';

export async function statusReportsPageContext(tenantSlug: string, keyPrefix: string, reportId?: string) {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const found = (await getPmWorkItemViewConfig(ctx)).projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
        if (!found) throw notFound('Project not found');
        // Each asks the module gate and the keys reading a report takes.
        if (reportId === undefined) await assertCanReadStatusReports(ctx);
        else if ((await getStatusReport(ctx, reportId)).projectId !== found.id) throw notFound('Status report not found');
        const archived = Boolean(found.archived);
        return { project: { id: found.id, key: found.keyPrefix, name: found.name, archived }, viewerId: ctx.userId, canWrite: !archived && mayWriteStatusReports(ctx) };
    });
}
