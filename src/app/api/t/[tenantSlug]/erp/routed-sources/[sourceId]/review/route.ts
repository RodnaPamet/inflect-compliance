import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reviewErpRoutedSource } from '@/app-layer/usecases/erp/routing';
import { ErpRoutingReviewBody } from '@/app-layer/schemas/erp/routing.schemas';

type Params = { tenantSlug: string; sourceId: string };

/** Decide a held source: confirm it on its route, or void it (P14.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { sourceId } = await params;
        const body = ErpRoutingReviewBody.parse(await req.json());
        return jsonResponse(await reviewErpRoutedSource(ctx, sourceId, body));
    }),
);
