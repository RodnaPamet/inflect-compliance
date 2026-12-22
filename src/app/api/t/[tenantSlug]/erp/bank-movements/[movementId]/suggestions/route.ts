import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { suggestErpBankMatches } from '@/app-layer/usecases/erp/bank-matches';

type Params = { tenantSlug: string; movementId: string };

/** What a bank transaction may have paid, ranked with its evidence (P20.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (_req: NextRequest, { params }, ctx) => {
        const { movementId } = await params;
        return jsonResponse(await suggestErpBankMatches(ctx, movementId));
    }),
);
