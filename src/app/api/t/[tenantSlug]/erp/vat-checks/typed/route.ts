import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpVatCheck } from '@/app-layer/usecases/erp/vat-checks';
import { ErpVatCheckRecordBody } from '@/app-layer/schemas/erp/checks.schemas';

type Params = { tenantSlug: string };

/** Write down what VIES's own page said to a person (P30). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.records_manage', async (req: NextRequest, _route, ctx) => {
        const result = await recordErpVatCheck(ctx, ErpVatCheckRecordBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
