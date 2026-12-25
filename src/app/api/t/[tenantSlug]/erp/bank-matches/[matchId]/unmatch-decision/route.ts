import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpBankUnmatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { ErpBankUnmatchDecisionBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; matchId: string };

/** Approve or decline undoing a bank match (P20.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await decideErpBankUnmatch(ctx, matchId, ErpBankUnmatchDecisionBody.parse(await req.json())));
    }),
);
