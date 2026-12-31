/**
 * What a query finds in the PM module by its words and by its meaning, as one
 * list (Islestone module 6.5c):
 * `GET /api/t/:slug/pm/search/related?q=<query>[&only=meaning]`. The route asks
 * `pm_projects.view`, as `/pm/search` does; items and pages are each left out for
 * a caller who may not read them. `meta.byMeaning` says whether the texts were
 * searched by meaning; where not, the answer is what the words found. Limited on
 * its own, since each request embeds its query. The query is never logged.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { relatedSearchLimited } from '@/lib/pm/search/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { findRelated } from '@/app-layer/usecases/pm/related';
import { PmRelatedQuerySchema } from '@/app-layer/schemas/pm/search.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const { q, only } = PmRelatedQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return relatedSearchLimited(req, ctx) ?? jsonResponse(await findRelated(ctx, q ?? '', { only }));
    }),
);
