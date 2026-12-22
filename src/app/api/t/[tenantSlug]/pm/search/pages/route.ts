/**
 * Search over the PM module's pages (Islestone module A11d; Islestone's
 * `search/pages` route, sub-phase 4.1f, same licensor):
 * `GET /api/t/:slug/pm/search/pages?q=<query>[&limit=<n>]`, by title, body and
 * page comment, in the shape of `/pm/search`. The route asks `pm_pages.view`;
 * the usecase asks the module gate and the key again. The query is never
 * logged.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { searchPages } from '@/app-layer/usecases/pm/page-search';
import { PmSearchQuerySchema } from '@/app-layer/schemas/pm/search.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_pages.view', async (req: NextRequest, _args, ctx) => {
        const { q, limit } = PmSearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchPages(ctx, q ?? '', { perTypeLimit: limit }));
    }),
);
