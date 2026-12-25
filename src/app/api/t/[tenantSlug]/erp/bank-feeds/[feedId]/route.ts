import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';

type Params = { tenantSlug: string; feedId: string };

/** One bank feed with its consent and checkpoints (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { feedId } = await params;
        return jsonResponse(await getErpBankFeed(ctx, feedId));
    }),
);
