import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmQuote } from '@/app-layer/usecases/crm/quotes';

/** One quote: its summary, every revision, and the newest in full with its integrity re-checked (P06.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, quoteId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmQuote(ctx, params.quoteId));
    }),
);
