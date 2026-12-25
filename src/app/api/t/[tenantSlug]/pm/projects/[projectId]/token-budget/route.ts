/**
 * A project's monthly token budget for the agents that work on its items
 * (Islestone module 6.3f; the module's own, Islestone has none):
 * `pm_projects.edit`. GET answers it with what the month's runs used and may
 * still use; PUT `{ budget }` sets it, `null` for none and 0 for no runs.
 * Audited `PROJECT_UPDATED`.
 */
import type { NextRequest } from 'next/server';

import { ProjectTokenBudgetSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { getProjectTokenBudget, setProjectTokenBudget } from '@/app-layer/usecases/pm/project-token-budget';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await getProjectTokenBudget(ctx, params.projectId)),
    ),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, ProjectTokenBudgetSchema);
        return jsonResponse(await setProjectTokenBudget(ctx, params.projectId, input));
    }),
);
