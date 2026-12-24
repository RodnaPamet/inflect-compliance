import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';

type Params = { tenantSlug: string; matchId: string };

/** One bank match, its reasons and what approving it would leave (P20.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await getErpBankMatch(ctx, matchId));
    }),
);
