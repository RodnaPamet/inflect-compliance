/**
 * Page links' chips: `?ids=` (at most 100, comma-separated), each answered with
 * the page's current title, or "No access" alike for a missing, deleted or
 * unreadable page. (Islestone module A26a; Islestone's route of the same path,
 * sub-phase 4.1c, same licensor.) Under `pm_pages.view`; the usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getPageRefs } from '@/app-layer/usecases/pm/page-links';
import { PAGE_REFS_MAX } from '@/lib/pm/pages/types';
import { parseRefIds } from '@/lib/pm/work-items/refs';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.view', async (req: NextRequest, _args, ctx) => {
        const ids = parseRefIds(req.nextUrl.searchParams.get('ids'), PAGE_REFS_MAX);
        if (!ids) throw badRequest(`Name at most ${PAGE_REFS_MAX} pages by id.`, { reason: 'TOO_MANY_REFS' });
        return jsonResponse(await getPageRefs(ctx, ids));
    }),
);
