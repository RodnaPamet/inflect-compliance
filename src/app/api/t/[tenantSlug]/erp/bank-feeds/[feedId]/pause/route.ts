import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { pauseErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { ErpBankFeedPauseBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; feedId: string };

/** Pause or resume a bank feed (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { feedId } = await params;
        return jsonResponse(await pauseErpBankFeed(ctx, feedId, ErpBankFeedPauseBody.parse(await req.json())));
    }),
);
