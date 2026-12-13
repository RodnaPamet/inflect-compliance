import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmLead, listCrmLeads } from '@/app-layer/usecases/crm/leads';
import { CrmLeadCreateBody, CrmLeadListQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * The lead inbox: the leads the caller may see (`queue=mine` for their own,
 * `unassigned` for the review queue), and a lead recorded by hand. A repeated
 * `Idempotency-Key` (or `submissionKey`) with the same lead returns the
 * recorded lead (200); another lead under it is refused (409).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmLeads(ctx, CrmLeadListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.leads_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmLeadCreateBody);
        const submissionKey = body.submissionKey ?? req.headers.get('idempotency-key') ?? undefined;
        const result = await createCrmLead(ctx, { ...body, submissionKey });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
