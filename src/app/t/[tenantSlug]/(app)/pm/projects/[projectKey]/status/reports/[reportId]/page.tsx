import { StatusReportView } from '@/components/pm/status/reports/StatusReportView';
import { statusReportsPageContext } from '@/lib/pm/server/status-report-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One status report of a PM project (Islestone module 7.4b): read once it is filed,
 * written while it is a draft. A report that is not this project's, like an unknown
 * one, is a 404.
 */
export default async function PmStatusReportPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string; reportId: string }> }) {
    const { tenantSlug, projectKey, reportId } = await params;
    const id = decodeURIComponent(reportId);
    const { project, canWrite } = await statusReportsPageContext(tenantSlug, decodeURIComponent(projectKey), id);
    // Keyed: one report's unsaved text is never shown under another.
    return <StatusReportView key={id} reportId={id} project={project} canWrite={canWrite} back={{ smart: true }} />;
}
