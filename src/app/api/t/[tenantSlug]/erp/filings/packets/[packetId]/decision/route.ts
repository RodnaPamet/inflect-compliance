import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpFilingPacket, returnErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingPacketDecisionBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; packetId: string };

/** Approve the exact content read, or return it to whoever prepared it (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { packetId } = await params;
        const input = ErpFilingPacketDecisionBody.parse(await req.json());
        return jsonResponse(input.decision === 'APPROVE' ? await approveErpFilingPacket(ctx, packetId, input) : await returnErpFilingPacket(ctx, packetId, input));
    }),
);
