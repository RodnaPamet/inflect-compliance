import { getTranslations } from 'next-intl/server';

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { WorkItemsView } from '@/components/pm/work-items/WorkItemsView';
import { mayViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { pmWorkItemPageContext, serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * Every work item the reader sees across the PM module's projects
 * (Islestone module A3; Islestone's `/work-items`).
 */
export default async function PmWorkItemsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { ctx, config, affordances, savedViews } = await pmWorkItemPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.workItems');
    return (
        <WorkConfigProvider config={config} affordances={affordances} live>
            <WorkItemsView scope={{}} title={t('list.title')} description={t('list.description')} viewKey="workspace" savedViews={savedViews} forecast={mayViewAnalytics(ctx)} serverFilters={serverFiltersOf(await searchParams)} />
        </WorkConfigProvider>
    );
}
