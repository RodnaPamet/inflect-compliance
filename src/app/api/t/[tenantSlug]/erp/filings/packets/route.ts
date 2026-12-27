import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpFilingPackets, prepareErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { ErpFilingPacketListQuery, ErpFilingPacketPrepareBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string };

/** The corporate tax and SAF-T packets of a book (P19). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingPacketListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listErpFilingPackets(ctx, input));
    }),
);

/** Prepare a packet for a period, or a corrected one after a settled packet. The same command replays. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, _route, ctx) => {
        const input = ErpFilingPacketPrepareBody.parse(await req.json());
        const result = await prepareErpFilingPacket(ctx, input);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
