/**
 * Remove a holiday from a PM team's own working calendar (Islestone module
 * A14; Islestone's route of the same path, same licensor). Key:
 * `pm_admin.manage`; the usecase asks the module gate and the key again. The
 * settings page sends it from the undo toast.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeTeamHoliday } from '@/app-layer/usecases/pm/working-calendar';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string; holidayId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeTeamHoliday(ctx, params.teamId, params.holidayId));
    }),
);
