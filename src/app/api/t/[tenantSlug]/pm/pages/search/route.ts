/**
 * Pages by title (GET, `?q=`, optionally `scope=workspace` or `projectId=`):
 * the move dialog's parent search. (Islestone module A24; Islestone's route of
 * the same path, sub-phase 4.1a, same licensor.) Under `pm_pages.view`; the
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { searchPageTitles, treeRefOf } from '@/app-layer/usecases/pm/page';
import { PageSearchQuerySchema } from '@/app-layer/schemas/pm/page.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.view', async (req: NextRequest, _args, ctx) => {
        const { q, scope, projectId } = PageSearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchPageTitles(ctx, q, scope || projectId ? treeRefOf({ projectId }) : undefined));
    }),
);
