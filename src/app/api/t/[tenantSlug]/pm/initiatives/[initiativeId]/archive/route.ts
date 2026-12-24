/**
 * Archive a Completed or Cancelled PM initiative, or unarchive it.
 * (Islestone module A16; Islestone's `initiatives/[initiativeId]/archive` route, sub-phase 3.2, same
 * licensor.)
 *
 * Key: `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setInitiativeArchived } from '@/app-layer/usecases/pm/initiative';
import { SetArchivedSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetArchivedSchema);
        return jsonResponse(await setInitiativeArchived(ctx, params.initiativeId, input.archived));
    }),
);
