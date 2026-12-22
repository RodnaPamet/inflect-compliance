import { InitiativeView } from '@/components/pm/goals/InitiativeView';
import { initiativePageContext } from '@/lib/pm/server/goal-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One PM initiative, the roadmap's "portfolio page" (Islestone module A16d;
 * Islestone's `/roadmap/initiatives/<id>`, its owner decision 221): its goal,
 * progress, health and its history, and its projects. A missing or deleted
 * initiative, or a reader without `pm_goals.view`, is a 404.
 */
export default async function PmInitiativePage({ params }: { params: Promise<{ tenantSlug: string; initiativeId: string }> }) {
    const { tenantSlug, initiativeId } = await params;
    const { detail, goalOptions, projects, teams, affordances, settings, forecast } = await initiativePageContext(tenantSlug, decodeURIComponent(initiativeId));
    return (
        <InitiativeView
            key={detail.initiative.id}
            initialDetail={detail}
            goalOptions={goalOptions}
            projects={projects}
            teams={teams}
            affordances={affordances}
            teamsHref={settings ? `/t/${tenantSlug}/admin/pm/teams` : undefined}
            forecast={forecast}
            back={{ smart: true }}
        />
    );
}
