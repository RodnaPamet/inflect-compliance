/**
 * The timeline: the list's filters, at most 5,000 items, the blocks relations
 * that touch them, their working calendars and deadlines; never the
 * scheduling engine's answer, which the browser computes from them.
 * (Islestone module A15; Islestone's route of the same path, same licensor.)
 * The answer is the compact form of `src/lib/pm/work-items/timeline-wire.ts`.
 * Above 5,000 items a 422 `TIMELINE_TOO_LARGE` carries the count; never a
 * cut-off list. The route asks its key; the usecase asks the module gate and
 * the key again, and project visibility narrows every read.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { splitListQuery, WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { encodeTimeline } from '@/lib/pm/work-items/timeline-wire';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
        const { rest, customFields } = splitListQuery(req.nextUrl.searchParams);
        // The list's order, page size and cursor do not apply: the timeline reads the whole scope.
        const { order: _order, dir: _dir, limit: _limit, cursor: _cursor, ...filters } = WorkItemQuerySchema.parse(rest);
        return jsonResponse(encodeTimeline(await getWorkItemTimeline(ctx, { ...filters, customFields })));
    }),
);
