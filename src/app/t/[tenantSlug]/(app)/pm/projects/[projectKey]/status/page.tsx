import { ProjectStatusView } from '@/components/pm/status/ProjectStatusView';
import { projectStatusPageContext } from '@/lib/pm/server/project-status-page.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's status over a period (Islestone module 7.4a), reached from
 * the project's page. An unknown or invisible project, and a reader without
 * `pm_analytics.view`, is a 404.
 */
export default async function PmProjectStatusPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, today, reportsPath } = await projectStatusPageContext(tenantSlug, decodeURIComponent(projectKey));
    return <ProjectStatusView project={project} today={today} reportsPath={reportsPath} back={{ smart: true }} />;
}
