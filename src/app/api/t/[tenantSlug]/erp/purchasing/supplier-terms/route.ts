import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpSupplierItemTerm, listErpSupplierItemTerms } from '@/app-layer/usecases/erp/supplier-terms';
import { ErpSupplierTermCreateBody, ErpSupplierTermListQuery } from '@/app-layer/schemas/erp/inventory.schemas';

/** What suppliers sell each item for (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, active, ...query } = ErpSupplierTermListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(
            await listErpSupplierItemTerms(ctx, { ...query, active: active === undefined ? undefined : active === 'true', pageSize: limit }),
        );
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpSupplierTermCreateBody.parse(await req.json());
        return jsonResponse(await createErpSupplierItemTerm(ctx, body), { status: 201 });
    }),
);
