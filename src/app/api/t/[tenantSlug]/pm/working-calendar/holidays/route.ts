/**
 * Add holidays to the workspace's PM working calendar: by hand, or "Copy
 * last year's"; a date already there is skipped. (Islestone module A14;
 * Islestone's route of the same path, same licensor; its decision 190.) Key:
 * `pm_admin.manage`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addWorkspaceHolidays } from '@/app-layer/usecases/pm/working-calendar';
import { AddHolidaysSchema } from '@/app-layer/schemas/pm/working-calendar.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _route, ctx) => {
        const input = await parseJsonBody(req, AddHolidaysSchema);
        return jsonResponse(await addWorkspaceHolidays(ctx, input), { status: 201 });
    }),
);
