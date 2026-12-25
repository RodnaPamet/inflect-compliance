import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { connectErpBankFeed } from '@/app-layer/usecases/erp/bank-feeds';
import { ErpBankFeedBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; bankAccountId: string };

/** Connect a read-only feed under a recorded consent (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        return jsonResponse(await connectErpBankFeed(ctx, bankAccountId, ErpBankFeedBody.parse(await req.json())));
    }),
);
