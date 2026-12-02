/**
 * GET /api/t/[tenantSlug]/external-audit/[area] — one page of an area's rows
 * for an External auditor (#6043): `?cursor=&limit=&q=`.
 *
 * `getExternalAuditCtx` admits a person holding the role and loads the grant;
 * the usecase asks the area's assert (an `AUTHZ_DENIED` row per refusal) and
 * reads through the grant's scope with a projection that names no person.
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getExternalAuditCtx } from '@/app-layer/context';
import { readExternalAuditArea } from '@/app-layer/usecases/external-audit-reads';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { notFound } from '@/lib/errors/types';
import { externalAuditAreaOfSlug } from '@/lib/external-audit/area-slugs';
import { MAX_LIMIT } from '@/lib/pagination';

const QuerySchema = z.object({
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
    q: z.string().max(100).optional(),
});

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string; area: string }> }) => {
        const p = await params;
        const area = externalAuditAreaOfSlug(p.area);
        if (!area) throw notFound('Not found');
        const ctx = await getExternalAuditCtx(p, req);
        const query = QuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await readExternalAuditArea(ctx, area, query));
    },
);
