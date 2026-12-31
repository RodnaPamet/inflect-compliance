/**
 * The new PM intake requests per visible project (GET, `pm_intake.view`;
 * Islestone module A8; Islestone's route of the same path, same licensor), or of
 * one project (`?projectId=`, f5: what its page's link to them says).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { IntakeCountQuerySchema } from '@/app-layer/schemas/pm/intake.schemas';
import { countPendingIntake } from '@/app-layer/usecases/pm/intake-request';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.view', async (req: NextRequest, _args, ctx) => {
        const query = IntakeCountQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await countPendingIntake(ctx, query));
    }),
);
