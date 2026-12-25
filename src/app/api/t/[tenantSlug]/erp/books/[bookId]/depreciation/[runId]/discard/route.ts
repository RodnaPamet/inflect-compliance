import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { discardErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { ErpAssetCloseBody } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** Set a prepared batch aside (P18.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const body = ErpAssetCloseBody.parse(await req.json());
        return jsonResponse(await discardErpDepreciation(ctx, bookId, runId, body));
    }),
);
