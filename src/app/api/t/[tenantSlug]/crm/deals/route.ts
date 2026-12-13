import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmDeal, listCrmDeals } from '@/app-layer/usecases/crm/deals';
import { CrmDealCreateBody, CrmDealListQuery } from '@/app-layer/schemas/crm/deal.schemas';

/**
 * The deals the caller may see in one pipeline (the default one unless
 * `pipelineId` names another), filtered exactly as the pipeline report is,
 * and a new deal at an account the caller may see. A repeated
 * `Idempotency-Key` (or `createKey`) with the same deal returns the recorded
 * deal (200); another deal under it is refused (409).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmDeals(ctx, CrmDealListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.deals_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmDealCreateBody);
        const createKey = body.createKey ?? req.headers.get('idempotency-key') ?? undefined;
        const result = await createCrmDeal(ctx, { ...body, createKey });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
