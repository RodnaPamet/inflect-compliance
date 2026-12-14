import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmQuoteRevision } from '@/app-layer/usecases/crm/quotes';

/** One revision in full, as written, with its integrity re-checked (P06.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmQuoteRevision(ctx, params.revisionId));
    }),
);
