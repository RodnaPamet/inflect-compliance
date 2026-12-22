/**
 * The list rows of changed work items: `?ids=` (at most 100, comma-separated),
 * each answered with its list row, or `{ id, access: 'none' }` alike for a
 * missing, deleted or invisible item. The browser reads it once per batch of
 * change notices. (Islestone module A28a; Islestone's route of the same path,
 * sub-phase 4.3a, same licensor.) Under `pm_work_items.view`; the usecase asks
 * the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemRows } from '@/app-layer/usecases/pm/work-item-rows';
import { parseRefIds } from '@/lib/pm/work-items/refs';
import { WORK_ITEM_ROWS_MAX } from '@/lib/pm/work-items/rows';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
        const ids = parseRefIds(req.nextUrl.searchParams.get('ids'), WORK_ITEM_ROWS_MAX);
        if (!ids) throw badRequest(`Name at most ${WORK_ITEM_ROWS_MAX} work items by id.`, { reason: 'TOO_MANY_ROWS' });
        return jsonResponse(await getWorkItemRows(ctx, ids));
    }),
);
