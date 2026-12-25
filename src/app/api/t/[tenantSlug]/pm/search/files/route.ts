/**
 * Search over the names of files attached to the PM module's work items (Islestone
 * module A32g; Islestone's `search/files` route, sub-phase 4.4b, same licensor):
 * `GET /api/t/:slug/pm/search/files?q=<query>[&limit=<n>]`, the items and their
 * comments' files, in the shape of `/pm/search`. The route asks
 * `pm_projects.view`, as `/pm/search` does; whoever may not read work items finds
 * none. The query is never logged.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { searchFiles } from '@/app-layer/usecases/pm/attachment-search';
import { PmSearchQuerySchema } from '@/app-layer/schemas/pm/search.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const { q, limit } = PmSearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await searchFiles(ctx, q ?? '', { perTypeLimit: limit }));
    }),
);
