import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listUnsettledErpEffects } from '@/app-layer/usecases/erp/cutover/unsettled-effects';

type Params = { tenantSlug: string; bookId: string };

/** What left ERP for a book and has no confirmed outcome (Inflect Business P27). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listUnsettledErpEffects(ctx, { bookId }));
    }),
);
