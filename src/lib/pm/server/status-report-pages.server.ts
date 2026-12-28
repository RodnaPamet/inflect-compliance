/**
 * What a PM project's status report pages read on the server (Islestone module
 * 7.4b): the request context, the project by its key, whether the viewer may write
 * its reports (`mayWriteStatusReports`; nobody in an archived project), and, for one
 * report's page, that the report is this project's. The reports are the pages' own
 * reads. A viewer without the keys, an unknown project and an invisible one are each
 * a 404. A bell and an email about a report hold the key its project had then (7.4c):
 * where no project the viewer sees has that key now, a report they may read is shown
 * under the key it has.
 */
import { getTenantCtx } from '@/app-layer/context';
import { tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { assertCanReadStatusReports, mayWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { getStatusReport } from '@/app-layer/usecases/pm/status-report';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { notFound } from '@/lib/errors/types';
import { statusReportPath } from '@/lib/pm/status/report-types';

import { orNotFound } from './work-item-pages.server';

export async function statusReportsPageContext(tenantSlug: string, keyPrefix: string, reportId?: string) {
    const page = await orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const found = (await getPmWorkItemViewConfig(ctx)).projects.find((p) => p.keyPrefix === keyPrefix.toUpperCase());
        // Each asks the module gate and the keys reading a report takes.
        const report = reportId === undefined ? null : await getStatusReport(ctx, reportId);
        if (report === null) await assertCanReadStatusReports(ctx);
        if (!found && report) return { movedTo: statusReportPath(report.projectKey, report.id) };
        if (!found) throw notFound('Project not found');
        if (report && report.projectId !== found.id) throw notFound('Status report not found');
        const archived = Boolean(found.archived);
        return { project: { id: found.id, key: found.keyPrefix, name: found.name, isPrivate: found.isPrivate === true, archived }, viewerId: ctx.userId, canWrite: !archived && mayWriteStatusReports(ctx) };
    });
    // `next/navigation` is reached dynamically, as in `orNotFound`: the worker bundles this tree.
    if (page.movedTo !== undefined) return (await import('next/navigation')).redirect(tenantPageLink(tenantSlug, page.movedTo)!);
    return page;
}
