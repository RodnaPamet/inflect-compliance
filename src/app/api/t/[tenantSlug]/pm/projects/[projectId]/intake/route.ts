/**
 * Turn a PM project's intake on or off and set its notify list (PUT,
 * `pm_intake.manage`; Islestone module A8; Islestone's route of the same
 * path, same licensor). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { SetProjectIntakeSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_intake.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetProjectIntakeSchema);
        return jsonResponse(await setProjectIntake(ctx, params.projectId, input));
    }),
);
