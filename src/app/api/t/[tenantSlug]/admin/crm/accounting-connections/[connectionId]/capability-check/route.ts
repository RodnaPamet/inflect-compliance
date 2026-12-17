import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmAccountingCheckBody } from '@/app-layer/schemas/crm/accounting.schemas';
import { checkCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';

/**
 * Check what the book answers and record each result (P07.2). Reads only;
 * nothing is written to the book. A check that does not pass turns issuing
 * off in the same write.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAccountingCheckBody);
        return jsonResponse(await checkCrmAccountingConnection(ctx, params.connectionId, body));
    }),
);
