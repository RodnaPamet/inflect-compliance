import { MilestonesView } from '@/components/pm/milestones/MilestonesView';
import { milestonesPageContext } from '@/lib/pm/server/milestone-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's milestones (Islestone module A7b; Islestone's
 * `/projects/<key>/milestones`): each with its due date, progress and "late"
 * mark. An unknown or invisible project is a 404.
 */
export default async function PmMilestonesPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, milestones, affordances } = await milestonesPageContext(tenantSlug, decodeURIComponent(projectKey));
    return <MilestonesView project={project} initialMilestones={milestones} affordances={affordances} back={{ smart: true }} />;
}
