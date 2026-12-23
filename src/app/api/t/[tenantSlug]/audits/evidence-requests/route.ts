import { NextRequest } from 'next/server';
import { createEvidenceRequest, listEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { parseJsonBody } from '@/lib/validation/route';
import { CreateEvidenceRequestSchema, EvidenceRequestListQuerySchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Evidence requests (#6038).
 *
 * GET lists them under `audits.view`, filtered by audit, status, the caller's
 * own (`mine`) and overdue. Drafts appear only for someone doing fieldwork.
 * POST creates one, as a draft or opened, under `audits.fieldwork`.
 */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = EvidenceRequestListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(
            await listEvidenceRequests(ctx, {
                auditId: query.auditId,
                status: query.status,
                auditIds: query.auditIds,
                statuses: query.statuses,
                mine: query.mine,
                overdue: query.overdue === 'true',
                firmField1: query.firmField1,
                firmField2: query.firmField2,
                firmField3: query.firmField3,
                tag: query.tag,
            }),
        );
    }),
);

export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CreateEvidenceRequestSchema);
        return jsonResponse(await createEvidenceRequest(ctx, body), { status: 201 });
    }),
);
