import { MilestoneView } from '@/components/pm/milestones/MilestoneView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { milestonePageContext } from '@/lib/pm/server/milestone-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM milestone (Islestone module A7b; Islestone's
 * `/projects/<key>/milestones/<id>`): its due date and progress, and its work
 * items as a list or a board. An unknown or invisible milestone is a 404.
 */
export default async function PmMilestonePage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string; milestoneId: string }> }) {
    const { tenantSlug, projectKey, milestoneId } = await params;
    const { project, milestone, config, workItemAffordances, affordances, savedViews, forecast } = await milestonePageContext(
        tenantSlug,
        decodeURIComponent(projectKey),
        decodeURIComponent(milestoneId),
    );
    return (
        <WorkConfigProvider config={config} affordances={workItemAffordances} live>
            <MilestoneView project={project} initialMilestone={milestone} affordances={affordances} savedViews={savedViews} forecast={forecast} back={{ smart: true }} />
        </WorkConfigProvider>
    );
}
