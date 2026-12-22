import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { ErpBankMatchApproveBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; matchId: string };

/** Approve a proposed bank match: post it and settle what it paid (P20.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await approveErpBankMatch(ctx, matchId, ErpBankMatchApproveBody.parse(await req.json())));
    }),
);
