import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';

type Params = { tenantSlug: string; feedId: string };

/** Read what the bank has since the last read (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { feedId } = await params;
        return jsonResponse(await readErpBankFeed(ctx, feedId));
    }),
);
