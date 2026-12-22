/**
 * A work item type's default review steps and its Done check: read them (GET),
 * replace them as a whole (PUT). (Islestone module A13b; Islestone's route of
 * the same path, its ADR 0009, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; a change takes `pm_admin.manage`, as
 * the type itself. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTypeReviewSteps, setTypeReviewSteps } from '@/app-layer/usecases/pm/work-item-review-defaults';
import { SetTypeReviewStepsSchema } from '@/app-layer/schemas/pm/review.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; typeId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getTypeReviewSteps(ctx, params.typeId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; typeId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetTypeReviewStepsSchema);
        return jsonResponse(await setTypeReviewSteps(ctx, params.typeId, input));
    }),
);
