/**
 * Restore a deleted PM initiative.
 * (Islestone module A16; Islestone's `initiatives/[initiativeId]/restore` route, sub-phase 3.2, same
 * licensor.)
 *
 * Key: `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { restoreInitiative } from '@/app-layer/usecases/pm/initiative';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await restoreInitiative(ctx, params.initiativeId));
    }),
);
