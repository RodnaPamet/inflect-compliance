/**
 * A person's week as My time's status line reads it (Islestone module A20a;
 * Islestone's route of the same path, same licensor; its owner decisions 266,
 * 268 and 270): the switch, the timesheet (none: not submitted), the sums,
 * whether a timer counts in it, and what the caller may do.
 * `?week=YYYY-MM-DD[&userId=]`: one's own under `pm_time.track` or
 * `pm_time.view`; another member's also asks `pm_time.approve`, refused in the
 * usecase with an audited 403.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTimesheetWeek } from '@/app-layer/usecases/pm/timesheet';
import { TimesheetWeekQuerySchema } from '@/app-layer/schemas/pm/timesheet.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['pm_time.track', 'pm_time.view'], mode: 'any' }, async (req: NextRequest, _args, ctx) => {
        const query = TimesheetWeekQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getTimesheetWeek(ctx, query));
    }),
);
