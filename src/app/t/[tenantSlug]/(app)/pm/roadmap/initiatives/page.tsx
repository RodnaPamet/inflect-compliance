import { InitiativesView } from '@/components/pm/goals/InitiativesView';
import { initiativesPageContext } from '@/lib/pm/server/goal-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Initiatives (Islestone module A16d; Islestone's
 * `/roadmap/initiatives`, its owner decision 222): every initiative with the
 * goal it serves, its progress and health. A reader without `pm_goals.view`
 * gets a 404.
 */
export default async function PmInitiativesPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { initiatives, goalOptions, affordances } = await initiativesPageContext(tenantSlug);
    return (
        <InitiativesView
            initialInitiatives={initiatives}
            goalOptions={goalOptions}
            affordances={affordances}
            back={{ smart: true }}
            serverFilters={serverFiltersOf(await searchParams)}
        />
    );
}
