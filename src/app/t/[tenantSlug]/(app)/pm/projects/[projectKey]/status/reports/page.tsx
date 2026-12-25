import { StatusReportsView } from '@/components/pm/status/reports/StatusReportsView';
import { statusReportsPageContext } from '@/lib/pm/server/status-report-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's status reports (Islestone module 7.4b), reached from its Status
 * page. An unknown or invisible project, and a reader without the keys of the
 * Status page, is a 404.
 */
export default async function PmStatusReportsPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, viewerId, canWrite } = await statusReportsPageContext(tenantSlug, decodeURIComponent(projectKey));
    return <StatusReportsView project={project} viewerId={viewerId} canWrite={canWrite} back={{ smart: true }} />;
}
