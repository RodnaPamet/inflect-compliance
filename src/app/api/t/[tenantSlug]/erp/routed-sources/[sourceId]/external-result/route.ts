import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpExternalResult } from '@/app-layer/usecases/erp/routing';
import { ErpExternalResultBody } from '@/app-layer/schemas/erp/routing.schemas';

type Params = { tenantSlug: string; sourceId: string };

/** Record the external issuer's answer for a source routed to it (P14.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { sourceId } = await params;
        const body = ErpExternalResultBody.parse(await req.json());
        return jsonResponse(await recordErpExternalResult(ctx, sourceId, body));
    }),
);
