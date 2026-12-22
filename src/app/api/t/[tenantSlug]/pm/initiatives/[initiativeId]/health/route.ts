/**
 * Set a PM initiative's health, or clear it (`null`): a signed-in person's act,
 * never an API key's, an agent's or a job's.
 * (Islestone module A16; Islestone's `initiatives/[initiativeId]/health` route, sub-phase 3.2, same
 * licensor.)
 *
 * Key: `pm_goals.manage`. The usecase asks the module gate and the keys
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setInitiativeHealth } from '@/app-layer/usecases/pm/goal-health';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { SetHealthSchema } from '@/app-layer/schemas/pm/goal.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; initiativeId: string }>('pm_goals.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetHealthSchema);
        return jsonResponse(await setInitiativeHealth(ctx, params.initiativeId, input.health, expectedVersionFrom(req)));
    }),
);
