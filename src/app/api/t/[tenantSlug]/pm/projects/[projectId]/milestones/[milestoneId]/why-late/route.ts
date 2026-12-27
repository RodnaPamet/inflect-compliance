/**
 * Why a milestone is late or will be (GET; roadmap 7.5a): its items that end
 * after it, and what holds the last of them, the first cause first. The same
 * "what if" as an item's (`../../../../../work-items/[workItemId]/why-late`),
 * and as little stored.
 *
 * The route asks `pm_work_items.view`; the usecase asks the module gate and the
 * key again, and `pm_projects.view`. A milestone of another project, or of one
 * the caller cannot see, is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWhyMilestoneLate } from '@/app-layer/usecases/pm/why-late';
import { WhyLateQuerySchema } from '@/app-layer/schemas/pm/why-late.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; milestoneId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const whatIf = WhyLateQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getWhyMilestoneLate(ctx, params.milestoneId, { projectId: params.projectId, whatIf }));
    }),
);
