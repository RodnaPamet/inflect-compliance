import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { raiseErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { ErpDisputeBody } from '@/app-layer/schemas/erp/open-items.schemas';

type Params = { tenantSlug: string; openItemId: string };

/** Record an amount of an open item the counterparty disputes (P16.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { openItemId } = await params;
        const input = ErpDisputeBody.parse(await req.json());
        return jsonResponse(await raiseErpOpenItemDispute(ctx, openItemId, input));
    }),
);
