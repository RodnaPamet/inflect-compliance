import { RulesView } from '@/components/pm/automations/RulesView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { automationPageContext } from '@/lib/pm/server/automation-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM Automations page (Islestone module A35e; Islestone's `/automations`,
 * sub-phase 5.1b): the workspace's rules, a rule's sheet at `?rule=<id>`, the
 * builder and the templates. Read under `pm_automations.view`, asked on the
 * server (a 404 otherwise). A reader of work items gets the view configuration,
 * so a rule names its projects, states and labels and the builder can choose
 * them. Its other tabs are `/pm/automations/executions` and
 * `/pm/automations/analytics`.
 */
export default async function PmAutomationsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { affordances, work } = await automationPageContext(tenantSlug);
    const view = <RulesView affordances={affordances} configured={work !== null} serverFilters={serverFiltersOf(await searchParams)} />;
    if (!work) return view;
    return (
        <WorkConfigProvider config={work.config} affordances={work.affordances} live>
            {view}
        </WorkConfigProvider>
    );
}
