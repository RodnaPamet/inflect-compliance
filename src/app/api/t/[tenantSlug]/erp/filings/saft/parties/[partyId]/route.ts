import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSaftParty, saveErpSaftParty } from '@/app-layer/usecases/erp/saft/profile';
import { ErpSaftPartyBody, ErpSaftPartyQuery } from '@/app-layer/schemas/erp/saft.schemas';

type Params = { tenantSlug: string; partyId: string };

/** One customer's or supplier's details for the file (P19). A personal number shows its last four digits. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const input = ErpSaftPartyQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpSaftParty(ctx, { ...input, partyId: params.partyId }));
    }),
);

/** State them. A masked personal number sent back unchanged means the stored one. */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const input = ErpSaftPartyBody.parse(await req.json());
        return jsonResponse(await saveErpSaftParty(ctx, { ...input, partyId: params.partyId }));
    }),
);
