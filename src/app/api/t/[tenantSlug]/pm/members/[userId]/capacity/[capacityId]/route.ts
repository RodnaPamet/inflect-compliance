/**
 * Remove a member's capacity change whose Monday has not come (Islestone module
 * A21a; Islestone's route of the same path, sub-phase 3.5a, same licensor; its
 * owner decision 284): 409 `CAPACITY_IN_EFFECT` for one in effect or past.
 * `pm_workload.manage` as a person, `If-Match` optional; audited
 * `MEMBER_CAPACITY_REMOVED`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeMemberCapacity } from '@/app-layer/usecases/pm/workload-capacity';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; userId: string; capacityId: string }>('pm_workload.manage', async (req: NextRequest, { params }, ctx) => {
        await removeMemberCapacity(ctx, params.userId, params.capacityId, expectedVersionFrom(req));
        return jsonResponse({ removed: true });
    }),
);
