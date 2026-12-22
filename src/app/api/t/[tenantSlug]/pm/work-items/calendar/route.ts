/**
 * The calendar view: the list's filters, the items due in a window of at most
 * 62 days (at most 2,000; above it a 422 `CALENDAR_TOO_LARGE` carries the
 * count, never a cut-off grid), the cycles, milestones and project due dates
 * around them, and the scope's working calendar. (Islestone module A17;
 * Islestone's route of the same path, same licensor.) The route asks its key;
 * the usecase asks the module gate and the key again, project visibility
 * narrows every read, and cycles or milestones the caller may not read are
 * named as omitted.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemCalendar } from '@/app-layer/usecases/pm/work-item-calendar';
import { CalendarWindowSchema, splitListQuery, WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
        const { rest, customFields } = splitListQuery(req.nextUrl.searchParams);
        const { from, to, ...listQuery } = rest;
        const window = CalendarWindowSchema.parse({ from, to });
        // The list's order, page size and cursor do not apply: the calendar reads the whole window.
        const { order: _order, dir: _dir, limit: _limit, cursor: _cursor, ...filters } = WorkItemQuerySchema.parse(listQuery);
        return jsonResponse(await getWorkItemCalendar(ctx, { ...filters, ...window, customFields }));
    }),
);
