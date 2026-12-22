import { AnalyticsView } from '@/components/pm/analytics/AnalyticsView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { analyticsPageContext } from '@/lib/pm/server/analytics-pages.server';
import { serverFiltersOf } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Analytics (Islestone module A22c; Islestone's `/analytics`
 * as its 3.6a and 3.6b had it): how work moves, over the work items the reader
 * sees. A reader without `pm_analytics.view` gets a 404.
 */
export default async function PmAnalyticsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const { config, affordances, today, timeZone } = await analyticsPageContext(tenantSlug);
    return (
        <WorkConfigProvider config={config} affordances={affordances}>
            <AnalyticsView today={today} timeZone={timeZone} serverFilters={serverFiltersOf(await searchParams)} />
        </WorkConfigProvider>
    );
}
