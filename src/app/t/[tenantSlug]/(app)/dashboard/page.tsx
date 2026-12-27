import { Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

import { getTenantCtx } from '@/app-layer/context';
import { getExecutiveDashboard } from '@/app-layer/usecases/dashboard';
import {
    getLatestPostureSummary,
    toPostureDto,
} from '@/app-layer/usecases/compliance-posture';
import {
    getComplianceTrends,
    type TrendPayload,
} from '@/app-layer/usecases/compliance-trends';

import { cachedSsrPayload } from '@/lib/cache/ssr-cache';
import { taskRowScopeKey } from '@/lib/cache/list-cache';
import { assertCanRead } from '@/app-layer/policies/common';
import DashboardClient from './DashboardClient';
import RecentActivityCard from './RecentActivityCard';
import AgenticGovernanceCard from './AgenticGovernanceCard';
import { dashboardQuickAddGates, mayReadRecentActivity } from './dashboard-gates';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { getTranslations } from 'next-intl/server';
import { MODULE_CLOSED } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { getAuditDashboard } from '@/app-layer/usecases/audit-dashboard';
import nextDynamic from 'next/dynamic';

// Its own chunk: an audit-edition workspace is the only one that renders it, so
// the picker and charts never weigh on every other workspace's dashboard.
const AuditDashboardClient = nextDynamic(() => import('./AuditDashboardClient'));

export const dynamic = 'force-dynamic';

/**
 * Executive Dashboard — server shell (Epic 69 hybrid SSR + SWR).
 *
 *   1. Fetch the executive payload, trends and posture summary once per
 *      navigation, so first paint carries real data.
 *   2. Hand them to `<DashboardClient>` as SWR `fallbackData`; the client
 *      revalidates on focus and on mutation-site `mutate(...)`.
 *   3. `RecentActivityCard` stays a server component, passed as `children`
 *      so its server boundary survives the client edge — and only for a
 *      viewer who can read the audit log (`mayReadRecentActivity`), so
 *      nobody else fetches its rows or sees the card.
 *
 * Per-viewer gates (quick adds, the activity card) are computed here from
 * the request context, OUTSIDE the payload cache below.
 */
export default async function DashboardPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const sp = await searchParams;

    // An audit-edition workspace's dashboard is the audit dashboard for one
    // client (Infleqt Audit 4a, decision 81), read fresh: its figures are a
    // handful of counts, and a request moved a moment ago must show.
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) === 'AUDIT') {
        const auditId = typeof sp.audit === 'string' && sp.audit ? sp.audit : null;
        const data = await getAuditDashboard(ctx, { auditId });
        return <AuditDashboardClient tenantSlug={tenantSlug} data={data} />;
    }

    const t = await getTranslations('dashboard');
    const tModules = await getTranslations('modules');

    // One parallel batch. Trends and the posture summary are best-effort:
    // a fresh tenant has neither yet, and the client renders their empty
    // states rather than failing the page. The payload counts tasks, so it is
    // cached per reader once the workspace holds a module, and the read check
    // runs on a hit too (see docs/response-caching.md).
    const { exec, trends, postureSummary } = await cachedSsrPayload({
        tenantId: ctx.tenantId,
        route: 'dashboard',
        scope: taskRowScopeKey(ctx),
        authorize: () => assertCanRead(ctx),
        ttlSeconds: 60,
        compute: async () => {
            const [exec, trends, postureRow] = await Promise.all([
                getExecutiveDashboard(ctx),
                getComplianceTrends(ctx, 30).catch((): TrendPayload | null => null),
                // Cheap cached-row read; never invokes an LLM.
                getLatestPostureSummary(ctx).catch(() => null),
            ]);
            return { exec, trends, postureSummary: toPostureDto(postureRow) };
        },
    });

    return (
        <DashboardClient
            // Somebody who followed a link to a module's page they may not open is told why they are here.
            notice={
                sp.notice === MODULE_CLOSED ? (
                    <InlineNotice variant="info" data-testid="module-closed">
                        {tModules('guard.closedHome')}
                    </InlineNotice>
                ) : null
            }
            initialExec={exec}
            initialTrends={trends}
            initialPostureSummary={postureSummary}
            quickAdds={dashboardQuickAddGates(ctx)}
            agentic={<AgenticGovernanceCard tenantSlug={tenantSlug} />}
        >
            {mayReadRecentActivity(ctx) ? (
                <Suspense
                    fallback={
                        <Card className="space-y-compact">
                            <Skeleton className="h-4 w-full sm:w-32" />
                        </Card>
                    }
                >
                    <RecentActivityCard
                        tenantSlug={tenantSlug}
                        label={t('recentActivity')}
                        noActivityLabel={t('noRecentActivity')}
                    />
                </Suspense>
            ) : null}
        </DashboardClient>
    );
}
