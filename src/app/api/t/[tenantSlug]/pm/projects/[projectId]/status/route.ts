/**
 * A project's status over a period (`?from=&to=`, both days in it): what was
 * done, added, moved out, slipped and is blocked, with its risk signals, and,
 * apart from them, who is over capacity for a person who may see workload
 * (Islestone module 7.4a). 400 `ANALYTICS_RANGE` past 366 days, 422
 * `ANALYTICS_TOO_LARGE` past the bounds of its reads.
 *
 * The route asks `pm_analytics.view`; the usecase asks the module gate and
 * that key again, and `pm_work_items.view`. A project the caller does not see
 * is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getProjectStatus } from '@/app-layer/usecases/pm/project-status';
import { CalendarWindowSchema } from '@/app-layer/schemas/pm/work-item.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_analytics.view', async (req: NextRequest, { params }, ctx) => {
        const period = CalendarWindowSchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getProjectStatus(ctx, params.projectId, period));
    }),
);
