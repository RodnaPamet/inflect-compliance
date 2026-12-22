import { SavedDashboardPage } from '@/components/pm/analytics/dashboard/DashboardPages';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { analyticsPageContext } from '@/lib/pm/server/analytics-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One saved dashboard (Islestone module A23d; Islestone's
 * `/analytics/dashboards/<id>`), in edit mode with `?edit=1` when the reader
 * may change it. The dashboard is read in the browser, so another person's
 * personal one says it cannot be found. A reader without `pm_analytics.view`
 * gets a 404.
 */
export default async function PmDashboardPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; dashboardId: string }>;
    searchParams: Promise<{ edit?: string | string[] }>;
}) {
    const { tenantSlug, dashboardId } = await params;
    const { edit } = await searchParams;
    const { config, affordances, dashboards, today, timeZone } = await analyticsPageContext(tenantSlug);
    return (
        <WorkConfigProvider config={config} affordances={affordances}>
            <SavedDashboardPage
                id={decodeURIComponent(dashboardId)}
                affordances={dashboards}
                today={today}
                timeZone={timeZone}
                startEditing={edit === '1'}
                back={{ smart: true }}
            />
        </WorkConfigProvider>
    );
}
