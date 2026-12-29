import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpReorderRule, listErpReorderRules } from '@/app-layer/usecases/erp/reorder-rules';
import { ErpReorderRuleCreateBody, ErpReorderRuleListQuery } from '@/app-layer/schemas/erp/reorder.schemas';

/** When each item is running low in each warehouse, and a new rule (P25.1c). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, active, ...query } = ErpReorderRuleListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(
            await listErpReorderRules(ctx, { ...query, active: active === undefined ? undefined : active === 'true', pageSize: limit }),
        );
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpReorderRuleCreateBody.parse(await req.json());
        return jsonResponse(await createErpReorderRule(ctx, body), { status: 201 });
    }),
);
