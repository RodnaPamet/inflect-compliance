import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { revokeErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { ErpBankFeedRevokeBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; feedId: string };

/** Revoke a bank feed for good (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { feedId } = await params;
        return jsonResponse(await revokeErpBankFeed(ctx, feedId, ErpBankFeedRevokeBody.parse(await req.json())));
    }),
);
