import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingPacketWithdrawBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; packetId: string };

/** Close a packet nobody will file (P19). An approved one takes the approval key too, asked by the usecase. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packetId } = await params;
        const input = ErpFilingPacketWithdrawBody.parse(await req.json());
        return jsonResponse(await withdrawErpFilingPacket(ctx, packetId, input));
    }),
);
