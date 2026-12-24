import { GoalView } from '@/components/pm/goals/GoalView';
import { goalPageContext } from '@/lib/pm/server/goal-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM goal (Islestone module A16d; Islestone's `/roadmap/goals/<id>`): its
 * ancestors, progress, health and its history, child goals, initiatives and
 * the items naming it. A missing or deleted goal, or a reader without
 * `pm_goals.view`, is a 404.
 */
export default async function PmGoalPage({ params }: { params: Promise<{ tenantSlug: string; goalId: string }> }) {
    const { tenantSlug, goalId } = await params;
    const { detail, goalOptions, affordances, forecast } = await goalPageContext(tenantSlug, decodeURIComponent(goalId));
    return <GoalView key={detail.goal.id} initialDetail={detail} goalOptions={goalOptions} affordances={affordances} forecast={forecast} back={{ smart: true }} />;
}
