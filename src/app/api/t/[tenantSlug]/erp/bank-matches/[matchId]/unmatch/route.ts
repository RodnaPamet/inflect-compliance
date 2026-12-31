import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { requestErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { ErpBankUnmatchBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; matchId: string };

/** Ask for an approved bank match to be undone (P20.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await requestErpBankUnmatch(ctx, matchId, ErpBankUnmatchBody.parse(await req.json())));
    }),
);
