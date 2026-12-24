/**
 * A PM team's own working calendar: read (`null` while the team uses the
 * workspace's), given or changed, and removed so the team goes back to the
 * workspace's. (Islestone module A14; Islestone's route of the same path,
 * same licensor; its decision 189.) Keys: `pm_projects.view` reads,
 * `pm_admin.manage` changes; the usecase asks the module gate and the key
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTeamWorkingCalendar, removeTeamWorkingCalendar, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { SetWorkingCalendarSchema } from '@/app-layer/schemas/pm/working-calendar.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getTeamWorkingCalendar(ctx, params.teamId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkingCalendarSchema);
        return jsonResponse(await setTeamWorkingCalendar(ctx, params.teamId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeTeamWorkingCalendar(ctx, params.teamId));
    }),
);
