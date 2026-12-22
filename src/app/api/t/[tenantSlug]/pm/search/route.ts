/**
 * Search over the PM module's work items and projects (Islestone module A11b;
 * Islestone's `search` route, sub-phase 2.7b, same licensor):
 * `GET /api/t/:slug/pm/search?q=<query>[&limit=<n>]`, ranked, capped per kind.
 * The route asks `pm_projects.view`; the usecase asks the module gate and the
 * key again, and leaves work items out for a caller who may not read them. The
 * query is never logged.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { PmSearchQuerySchema } from '@/app-layer/schemas/pm/search.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const { q, limit } = PmSearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchWorkspace(ctx, q ?? '', { perTypeLimit: limit }));
    }),
);
