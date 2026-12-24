/**
 * The workspace's PM working calendar: read with which teams have their own
 * (GET; the default while none is saved) and saved (PUT). (Islestone module
 * A14; Islestone's route of the same path, same licensor; its owner decisions
 * 189 to 193.) Keys: `pm_projects.view` reads, `pm_admin.manage` saves, as
 * teams and workflow states; the usecase asks the module gate and the key
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkingCalendars, setWorkspaceWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { SetWorkingCalendarSchema } from '@/app-layer/schemas/pm/working-calendar.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (_req: NextRequest, _route, ctx) => {
        return jsonResponse(await getWorkingCalendars(ctx));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _route, ctx) => {
        const input = await parseJsonBody(req, SetWorkingCalendarSchema);
        return jsonResponse(await setWorkspaceWorkingCalendar(ctx, input));
    }),
);
