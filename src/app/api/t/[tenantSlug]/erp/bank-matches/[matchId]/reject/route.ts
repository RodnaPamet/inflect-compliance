import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { ErpBankMatchRejectBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; matchId: string };

/** Turn a proposed bank match down (P20.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await rejectErpBankMatch(ctx, matchId, ErpBankMatchRejectBody.parse(await req.json())));
    }),
);
