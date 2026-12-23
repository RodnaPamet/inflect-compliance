import { NextRequest } from 'next/server';
import { getTaskMetrics } from '@/app-layer/usecases/task';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { cachedAggregationRead } from '@/lib/cache/aggregation-cache';
import { AGGREGATIONS } from '@/lib/cache/aggregation-registry';
import { taskRowScopeKey } from '@/lib/cache/list-cache';
import { assertCanReadTasks } from '@/app-layer/policies/task.policies';

/**
 * GET — tenant task KPI aggregate.
 *
 * Read-gated on `tasks.view` at the route, which matters because the
 * aggregate is served from `cachedAggregationRead`: a gate that lived only
 * inside the compute closure would be skipped entirely on a cache hit.
 * The row scope is the reader's own (P05.1a): a module's tasks are counted
 * only for somebody who may read them, so that person's aggregate is theirs.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>(
        'tasks.view',
        async (_req: NextRequest, _routeArgs, ctx) => {
            const metrics = await cachedAggregationRead({
                scopeKey: ctx.tenantId,
                rowScope: taskRowScopeKey(ctx),
                aggregation: 'tasks-metrics',
                dependsOn: AGGREGATIONS['tasks-metrics'].dependsOn,
                ttlSeconds: AGGREGATIONS['tasks-metrics'].ttlSeconds,
                authorize: () => assertCanReadTasks(ctx),
                compute: () => getTaskMetrics(ctx),
            });
            return jsonResponse(metrics);
        },
    ),
);
