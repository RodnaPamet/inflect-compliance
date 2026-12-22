import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSubledgerReconciliation } from '@/app-layer/usecases/erp/ledger-reports';

type Params = { tenantSlug: string; bookId: string };

/** Whether each control account agrees with its open items, per currency and source (P15.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await getErpSubledgerReconciliation(ctx, bookId));
    }),
);
