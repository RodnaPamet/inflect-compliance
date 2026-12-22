import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { submitErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingVersionBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; packetId: string };

/** Send a draft packet for approval (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packetId } = await params;
        const input = ErpFilingVersionBody.parse(await req.json());
        return jsonResponse(await submitErpFilingPacket(ctx, packetId, input));
    }),
);
