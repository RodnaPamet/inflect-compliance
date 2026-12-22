import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkloadView } from '@/components/pm/workload/WorkloadView';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';
import { workloadPageContext } from '@/lib/pm/server/workload-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Workload (Islestone module A21c; Islestone's `/workload`,
 * sub-phase 3.5): "My capacity and time off", then everyone's work by week
 * against their capacity. A reader without `pm_workload.view` gets a 404; a
 * reader of work items gets the view configuration, so a week's items open
 * their sheets.
 */
export default async function PmWorkloadPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { affordances, userId, today, work, recipientLists } = await workloadPageContext(tenantSlug);
    const view = (
        <WorkloadView
            affordances={affordances}
            userId={userId}
            today={today}
            options={{
                projects: work?.config.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })) ?? [],
                teams: work?.config.teams.map((x) => ({ id: x.id, name: x.name })) ?? [],
                recipientLists,
                readsItems: work !== null,
            }}
            serverFilters={serverFiltersOf(await searchParams)}
        />
    );
    if (!work) return view;
    return (
        <WorkConfigProvider config={work.config} affordances={work.affordances}>
            {view}
        </WorkConfigProvider>
    );
}
