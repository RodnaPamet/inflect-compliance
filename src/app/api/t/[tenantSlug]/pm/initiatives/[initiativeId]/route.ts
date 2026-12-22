/**
 * One PM initiative: its page with its projects (GET), change it (PATCH; a name
 * or description change names the version in `If-Match`), delete it (DELETE).
 * (Islestone module A16; Islestone's `initiatives/[initiativeId]` route, sub-phase 3.2, same
 * licensor.)
 *
 * Keys: read under `pm_goals.view`, changed under `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteInitiative, getInitiative, updateInitiative } from '@/app-layer/usecases/pm/initiative';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { UpdateInitiativeSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getInitiative(ctx, params.initiativeId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateInitiativeSchema);
        return jsonResponse(await updateInitiative(ctx, params.initiativeId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteInitiative(ctx, params.initiativeId));
    }),
);
