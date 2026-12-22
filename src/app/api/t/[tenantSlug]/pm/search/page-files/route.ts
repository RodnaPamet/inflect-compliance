/**
 * Search over the names of files attached to the PM module's pages (Islestone module
 * A32g; Islestone's `search/page-files` route, sub-phase 4.4c, same licensor):
 * `GET /api/t/:slug/pm/search/page-files?q=<query>[&limit=<n>]`, a page's own and
 * its comments' files, in the shape of `/pm/search`. The route asks
 * `pm_pages.view`; the usecase asks the module gate and the key again. The query is
 * never logged.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { searchPageFiles } from '@/app-layer/usecases/pm/attachment-search';
import { PmSearchQuerySchema } from '@/app-layer/schemas/pm/search.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.view', async (req: NextRequest, _args, ctx) => {
        const { q, limit } = PmSearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchPageFiles(ctx, q ?? '', { perTypeLimit: limit }));
    }),
);
