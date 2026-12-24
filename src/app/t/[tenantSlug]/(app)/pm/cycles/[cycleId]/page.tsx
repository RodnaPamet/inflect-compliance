import { CycleView } from '@/components/pm/cycles/CycleView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { cyclePageContext } from '@/lib/pm/server/cycle-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM cycle (Islestone module A6c; Islestone's `/cycles/<id>`): its scope,
 * started and completed items, the burn-up, and its work items as a list or
 * a board. An unknown or invisible cycle is a 404.
 */
export default async function PmCyclePage({ params }: { params: Promise<{ tenantSlug: string; cycleId: string }> }) {
    const { tenantSlug, cycleId } = await params;
    const { cycle, teamName, config, workItemAffordances, affordances, savedViews, forecast } = await cyclePageContext(tenantSlug, decodeURIComponent(cycleId));
    return (
        <WorkConfigProvider config={config} affordances={workItemAffordances} live>
            <CycleView initialCycle={cycle} teamName={teamName} affordances={affordances} savedViews={savedViews} forecast={forecast} back={{ smart: true }} />
        </WorkConfigProvider>
    );
}
