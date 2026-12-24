import { GoalsView } from '@/components/pm/goals/GoalsView';
import { goalsPageContext } from '@/lib/pm/server/goal-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Goals (Islestone module A16d; Islestone's `/roadmap/goals`,
 * its owner decision 222): the goal tree with progress and health. The writes
 * it offers are `goalAffordances`, asked on the server. A reader without
 * `pm_goals.view` gets a 404.
 */
export default async function PmGoalsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { goals, goalOptions, affordances } = await goalsPageContext(tenantSlug);
    return <GoalsView initialGoals={goals} goalOptions={goalOptions} affordances={affordances} back={{ smart: true }} serverFilters={serverFiltersOf(await searchParams)} />;
}
