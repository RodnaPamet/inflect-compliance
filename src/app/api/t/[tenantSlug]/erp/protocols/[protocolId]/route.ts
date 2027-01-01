import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSelfChargeProtocol } from '@/app-layer/usecases/erp/self-charge-protocols';

type Params = { tenantSlug: string; protocolId: string };

/** One self-charge protocol. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { protocolId } = await params;
        return jsonResponse(await getErpSelfChargeProtocol(ctx, protocolId));
    }),
);
