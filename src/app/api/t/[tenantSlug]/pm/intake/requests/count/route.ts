/**
 * The new PM intake requests per visible project (GET, `pm_intake.view`;
 * Islestone module A8; Islestone's route of the same path, same licensor).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { countPendingIntake } from '@/app-layer/usecases/pm/intake-request';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.view', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await countPendingIntake(ctx));
    }),
);
