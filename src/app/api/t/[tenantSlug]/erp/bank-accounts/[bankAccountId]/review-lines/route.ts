import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBankReviewLines } from '@/app-layer/usecases/erp/bank-statements';

type Params = { tenantSlug: string; bankAccountId: string };

/** Statement lines that may repeat a transaction already held (P20.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { bankAccountId } = await params;
        return jsonResponse(await listErpBankReviewLines(ctx, bankAccountId));
    }),
);
