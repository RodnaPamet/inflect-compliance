/**
 * What the assistant suggested to the reader (Islestone module 6.4c): `?ids=`
 * (at most 100, comma-separated), each with the change it would make and how it
 * stands. One that is not the reader's own, or is about an item they do not
 * see, is left out as one that never was. Under `pm_work_items.view`; the
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getSuggestions } from '@/app-layer/usecases/pm/suggestions';
import { SUGGESTIONS_MAX } from '@/lib/pm/suggestions/types';
import { parseRefIds } from '@/lib/pm/work-items/refs';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
        const ids = parseRefIds(req.nextUrl.searchParams.get('ids'), SUGGESTIONS_MAX);
        if (!ids) throw badRequest(`Name at most ${SUGGESTIONS_MAX} suggestions by id.`, { reason: 'TOO_MANY_REFS' });
        return jsonResponse(await getSuggestions(ctx, ids));
    }),
);
