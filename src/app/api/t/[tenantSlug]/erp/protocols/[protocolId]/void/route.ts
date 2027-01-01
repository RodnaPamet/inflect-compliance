import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { voidErpSelfChargeProtocol } from '@/app-layer/usecases/erp/self-charge-protocols';
import { ErpProtocolVoidBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; protocolId: string };

/** Void a protocol no approved return reports. It keeps its number. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { protocolId } = await params;
        return jsonResponse(await voidErpSelfChargeProtocol(ctx, protocolId, ErpProtocolVoidBody.parse(await req.json())));
    }),
);
