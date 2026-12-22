import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpIssuerRoute, getErpRouting } from '@/app-layer/usecases/erp/routing';
import { ErpRouteCreateBody } from '@/app-layer/schemas/erp/routing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** A book's issuer authority timeline (P14.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpRouting(ctx, bookId));
    }),
);

/** Add the next authority revision: a cutover to another issuer. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpRouteCreateBody.parse(await req.json());
        const route = await createErpIssuerRoute(ctx, bookId, body);
        return jsonResponse(route, { status: route.replayed ? 200 : 201 });
    }),
);
