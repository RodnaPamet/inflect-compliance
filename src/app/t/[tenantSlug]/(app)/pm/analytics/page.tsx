import { AnalyticsDashboardPage } from '@/components/pm/analytics/dashboard/DashboardPages';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { analyticsPageContext } from '@/lib/pm/server/analytics-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Analytics (Islestone module A22c, A23d; Islestone's
 * `/analytics`): the default dashboard over the work items the reader sees, or
 * the last dashboard they opened. A reader without `pm_analytics.view` gets a
 * 404.
 */
export default async function PmAnalyticsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { config, affordances, dashboards, today, timeZone } = await analyticsPageContext(tenantSlug);
    return (
        <WorkConfigProvider config={config} affordances={affordances}>
            <AnalyticsDashboardPage affordances={dashboards} today={today} timeZone={timeZone} />
        </WorkConfigProvider>
    );
}
