import { ExecutionLogView } from '@/components/pm/automations/ExecutionLogView';
import { automationSubpageContext } from '@/lib/pm/server/automation-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM automations' Execution log (Islestone module A35e; Islestone's
 * `/automations/executions`, sub-phase 5.1b): every execution, newest first, one
 * of them at `?execution=<id>`. Read under `pm_automations.view`, asked on the
 * server (a 404 otherwise).
 */
export default async function PmAutomationExecutionsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const affordances = await automationSubpageContext(tenantSlug);
    return <ExecutionLogView affordances={affordances} serverFilters={serverFiltersOf(await searchParams)} back={{ smart: true }} />;
}
