import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';

type Params = { tenantSlug: string; entryId: string };

/** One tax decision with the earlier ones about its document (P17.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { entryId } = await params;
        return jsonResponse(await getErpTaxEntry(ctx, entryId));
    }),
);
