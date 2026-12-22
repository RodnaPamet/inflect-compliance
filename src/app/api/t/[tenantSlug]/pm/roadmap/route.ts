/**
 * The PM module's roadmap (Islestone module A16e; Islestone's `roadmap` route,
 * sub-phase 3.2c, same licensor; its owner decisions 215 to 217): initiatives (or goals, `groupBy=goal`) and their
 * projects with derived bars, due dates as diamonds and the "No dates" rows,
 * under `pm_goals.view`; the usecase asks `pm_projects.view` too.
 * `?goalId=&initiativeId=&teamId=&leadUserId=&health=&status=&archived=&groupBy=`.
 * More than 500 projects is 422 `ROADMAP_TOO_LARGE` with the count.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getRoadmap } from '@/app-layer/usecases/pm/roadmap';
import { RoadmapQuerySchema } from '@/app-layer/schemas/pm/goal.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_goals.view', async (req: NextRequest, _args, ctx) => {
        const q = RoadmapQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getRoadmap(ctx, q));
    }),
);
