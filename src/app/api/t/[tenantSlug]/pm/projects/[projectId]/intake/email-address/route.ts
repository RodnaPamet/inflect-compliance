/**
 * Generate a new email address for a PM project's intake (POST,
 * `pm_intake.manage`; Islestone module A9c; Islestone's route of the same
 * path, same licensor): the old address, and every reply address built on it,
 * stops working at once.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { rotateProjectIntakeAddress } from '@/app-layer/usecases/pm/intake-settings';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_intake.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await rotateProjectIntakeAddress(ctx, params.projectId));
    }),
);
