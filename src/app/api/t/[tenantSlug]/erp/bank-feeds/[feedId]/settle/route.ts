import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { settleErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { ErpBankFeedSettleBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; feedId: string };

/** Roll a feed back to a verified checkpoint, or accept its gap (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { feedId } = await params;
        return jsonResponse(await settleErpBankFeed(ctx, feedId, ErpBankFeedSettleBody.parse(await req.json())));
    }),
);
