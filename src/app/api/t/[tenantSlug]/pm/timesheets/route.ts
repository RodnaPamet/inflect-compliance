/**
 * Timesheets (Islestone module A20a; Islestone's route of the same name, same
 * licensor; its owner decisions 256, 268, 269 and 278). GET
 * `?status=SUBMITTED|DECIDED&cursor=`: the weeks waiting for a decision, oldest
 * first, or those decided in the last 12 weeks (`pm_time.approve`). POST
 * `{ week }`: submit one's own week while approval is on (`pm_time.track`, a
 * signed-in person). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listTimesheets, submitTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { SubmitTimesheetSchema, TimesheetListQuerySchema } from '@/app-layer/schemas/pm/timesheet.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.approve', async (req: NextRequest, _args, ctx) => {
        const query = TimesheetListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listTimesheets(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.track', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, SubmitTimesheetSchema);
        return jsonResponse(await submitTimesheet(ctx, input), { status: 201 });
    }),
);
