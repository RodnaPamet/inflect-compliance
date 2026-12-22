import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { previewErpSale } from '@/app-layer/usecases/erp/routing';
import { ErpSalePreviewBody } from '@/app-layer/schemas/erp/routing.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Preview the journal a sale would make on a day (P14.3). Writes nothing. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const body = ErpSalePreviewBody.parse(await req.json());
        return jsonResponse(await previewErpSale(ctx, bookId, body));
    }),
);
