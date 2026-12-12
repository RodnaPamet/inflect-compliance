/**
 * GET /api/t/[tenantSlug]/client/requests — every evidence request a Client
 * sees, in one table (Infleqt Audit 3b, #6237; owner decision 65). Filters:
 * `status`, `auditId`, `mine=1` (only those asked of me).
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { listClientEvidenceRequests } from '@/app-layer/usecases/client-evidence-requests';
import { EVIDENCE_REQUEST_STATUSES } from '@/lib/audit-evidence-requests/rules';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

const QuerySchema = z.object({
    status: z.enum(EVIDENCE_REQUEST_STATUSES).optional(),
    auditId: z.string().min(1).max(64).optional(),
    mine: z.enum(['1', 'true']).optional(),
});

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
        const ctx = await getClientCtx(await params, req);
        const sp = req.nextUrl.searchParams;
        const q = QuerySchema.parse({
            status: sp.get('status') || undefined,
            auditId: sp.get('auditId') || undefined,
            mine: sp.get('mine') || undefined,
        });
        return jsonResponse(await listClientEvidenceRequests(ctx, { status: q.status, auditId: q.auditId, mine: Boolean(q.mine) }));
    },
);
