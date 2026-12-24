import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';

type Params = { tenantSlug: string; packetId: string };

/** One packet: its content, findings, revisions, attempts and what this person may do (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packetId } = await params;
        return jsonResponse(await getErpFilingPacket(ctx, packetId));
    }),
);
