/**
 * GET /api/t/:tenantSlug/audits/readiness/overview
 *
 * Page-data endpoint for the audit-readiness overview page. Replaces
 * the previous client-side 1+N waterfall (cycles list followed by
 * per-cycle readiness fetches) with one server-side aggregation.
 *
 * Response shape mirrors `ReadinessOverviewPayload` — see the
 * `getReadinessOverview` docblock for failure-mode semantics.
 */
import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { getReadinessOverview } from '@/app-layer/usecases/audit-readiness';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { cachedAggregationRead } from '@/lib/cache/aggregation-cache';
import { AGGREGATIONS } from '@/lib/cache/aggregation-registry';
import { taskRowScopeKey } from '@/lib/cache/list-cache';
import { assertCanViewPack } from '@/app-layer/policies/audit-readiness.policies';
import { canViewDomain } from '@/app-layer/policies/discovery.policies';

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> }) => {
        const params = await paramsPromise;
        const ctx = await getTenantCtx(params, req);
        const overview = await cachedAggregationRead({
            scopeKey: ctx.tenantId,
            rowScope: taskRowScopeKey(ctx),
            // Each score's gaps name controls and tasks, and are narrowed to
            // the registers the reader may view.
            variant: { controls: canViewDomain(ctx, 'controls'), tasks: canViewDomain(ctx, 'tasks') },
            aggregation: 'audits-readiness-overview',
            dependsOn: AGGREGATIONS['audits-readiness-overview'].dependsOn,
            ttlSeconds: AGGREGATIONS['audits-readiness-overview'].ttlSeconds,
            authorize: () => assertCanViewPack(ctx),
            compute: () => getReadinessOverview(ctx),
        });
        return jsonResponse(overview);
    },
);
