/**
 * Add holidays to a PM team's own working calendar: by hand, "Copy last
 * year's" or "Copy the workspace's holidays"; a date already there is
 * skipped. (Islestone module A14; Islestone's route of the same path, same
 * licensor; its decision 190.) Key: `pm_admin.manage`; the usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addTeamHolidays } from '@/app-layer/usecases/pm/working-calendar';
import { AddHolidaysSchema } from '@/app-layer/schemas/pm/working-calendar.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AddHolidaysSchema);
        return jsonResponse(await addTeamHolidays(ctx, params.teamId, input), { status: 201 });
    }),
);
