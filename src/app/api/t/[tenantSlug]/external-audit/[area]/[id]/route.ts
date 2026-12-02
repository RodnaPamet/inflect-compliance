/**
 * GET /api/t/[tenantSlug]/external-audit/[area]/[id] — one record of an area
 * for an External auditor (#6043); an audit pack answers with its pack view.
 * A record outside the grant's scope is a 404, like a missing one.
 */
import { NextRequest } from 'next/server';
import { getExternalAuditCtx } from '@/app-layer/context';
import { readExternalAuditRecord } from '@/app-layer/usecases/external-audit-reads';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { notFound } from '@/lib/errors/types';
import { externalAuditAreaOfSlug } from '@/lib/external-audit/area-slugs';

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string; area: string; id: string }> }) => {
        const p = await params;
        const area = externalAuditAreaOfSlug(p.area);
        if (!area) throw notFound('Not found');
        const ctx = await getExternalAuditCtx(p, req);
        return jsonResponse(await readExternalAuditRecord(ctx, area, p.id));
    },
);
