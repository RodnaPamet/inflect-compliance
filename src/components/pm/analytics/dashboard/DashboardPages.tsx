'use client';

/**
 * The two dashboard pages' client halves (Islestone module A23d; Islestone's
 * `components/analytics/dashboard/DashboardPages.tsx`, sub-phase 3.6d, same
 * licensor; its owner decision 326): the Analytics page shows the default
 * composition, or sends the reader to the last dashboard they opened while
 * they can still see it; a dashboard's page reads it and shows it, or says it
 * cannot be found (another person's personal dashboard, or one deleted).
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useLocalStorage } from '@/components/ui/hooks';
import type { DashboardPageAffordances } from '@/lib/pm/analytics/dashboard';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { DashboardView, DASHBOARD_PAGES, DEFAULT_ID, LAST_DASHBOARD_KEY } from './DashboardView';
import { useDashboard, useDashboardList } from './use-dashboards';

interface PageProps {
    affordances: DashboardPageAffordances;
    /** Today in the workspace calendar's zone, from the server. */
    today: string;
    timeZone: string;
}

export function AnalyticsDashboardPage(props: PageProps) {
    const router = useRouter();
    const href = useTenantHref();
    const [last] = useLocalStorage<string>(LAST_DASHBOARD_KEY, DEFAULT_ID);
    const list = useDashboardList();
    const remembered = last !== DEFAULT_ID && list.data?.dashboards.some((d) => d.id === last) ? last : null;
    useEffect(() => {
        if (remembered) router.replace(href(DASHBOARD_PAGES.one(remembered)));
    }, [remembered, router, href]);
    return <DashboardView dashboard={null} {...props} />;
}

export function SavedDashboardPage({ id, startEditing, back, ...props }: PageProps & { id: string; startEditing: boolean; back: { smart: true } }) {
    const t = useTranslations('modules.pm.analytics.dashboards');
    const { data, error } = useDashboard(id);
    if (data) return <DashboardView key={data.id} dashboard={data} startEditing={startEditing} back={back} {...props} />;
    const gone = error instanceof ApiClientError && error.status === 404;
    return (
        <DashboardLayout header={{ title: gone ? t('notFoundTitle') : t('loadingTitle'), back }} data-testid="pm-analytics-page">
            <p role={error && !gone ? 'alert' : 'status'} className="text-sm text-content-muted">
                {gone ? t('notFound') : error ? t('loadFailed') : t('loading')}
            </p>
        </DashboardLayout>
    );
}
