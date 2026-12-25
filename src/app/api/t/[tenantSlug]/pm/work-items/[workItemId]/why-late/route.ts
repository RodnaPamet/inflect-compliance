/**
 * Why a work item is late or will be (GET; roadmap 7.5a): the items, days off
 * and dates that hold it, the first cause first, as the project's timeline has
 * them. With `?workItemId=` and one of `days`, `startDate` or `dueDate`, also
 * what the engine says if that item of the chain had that length or date.
 * Reads only: a "what if" is stored nowhere.
 *
 * The route asks `pm_work_items.view`; the usecase asks the module gate and the
 * key again, and answers 404 for an item the caller cannot see. A project too
 * large for a timeline, or with items that block each other in a loop, is a
 * state of the answer and not an error.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWhyItemLate } from '@/app-layer/usecases/pm/why-late';
import { WhyLateQuerySchema } from '@/app-layer/schemas/pm/why-late.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const whatIf = WhyLateQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getWhyItemLate(ctx, params.workItemId, whatIf));
    }),
);
