/**
 * GET /api/t/[tenantSlug]/client/requests — every evidence request a Client
 * sees, in one table (Infleqt Audit 3b, #6237; owner decision 65). Filters:
 * `status`, `auditId`, `mine=1` (only those asked of me), and the
 * comma-separated `auditIds` and `statuses` a list past its cap sends so that
 * the database narrows before the read stops (4UH).
 */
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getClientCtx } from '@/app-layer/context';
import { listClientEvidenceRequests } from '@/app-layer/usecases/client-evidence-requests';
import { EVIDENCE_REQUEST_STATUSES } from '@/lib/audit-evidence-requests/rules';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { EvidenceRequestListNarrowingShape } from '@/lib/schemas';

const QuerySchema = z.object({
    status: z.enum(EVIDENCE_REQUEST_STATUSES).optional(),
    auditId: z.string().min(1).max(64).optional(),
    ...EvidenceRequestListNarrowingShape,
    mine: z.enum(['1', 'true']).optional(),
});

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
        const ctx = await getClientCtx(await params, req);
        const sp = req.nextUrl.searchParams;
        const q = QuerySchema.parse({
            status: sp.get('status') || undefined,
            auditId: sp.get('auditId') || undefined,
            auditIds: sp.get('auditIds') || undefined,
            statuses: sp.get('statuses') || undefined,
            mine: sp.get('mine') || undefined,
        });
        return jsonResponse(
            await listClientEvidenceRequests(ctx, {
                status: q.status,
                auditId: q.auditId,
                auditIds: q.auditIds,
                statuses: q.statuses,
                mine: Boolean(q.mine),
            }),
        );
    },
);
