/**
 * Name a PM project's initiative, or clear it (`null`); `If-Match` optional.
 * (Islestone module A16; Islestone's `projects/[projectId]/initiative` route, sub-phase 3.2, same
 * licensor.)
 *
 * Keys: `pm_projects.edit`, and naming one also `pm_goals.view`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setProjectInitiative } from '@/app-layer/usecases/pm/initiative';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { SetProjectInitiativeSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetProjectInitiativeSchema);
        return jsonResponse(await setProjectInitiative(ctx, params.projectId, input, expectedVersionFrom(req)));
    }),
);
