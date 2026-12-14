import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmAccountingConnectionUpdateBody } from '@/app-layer/schemas/crm/accounting.schemas';
import { getCrmAccountingConnection, updateCrmAccountingConnection } from '@/app-layer/usecases/crm/accounting-connections';

/** One accounting connection: its last check, what stays open, and what the caller may do (P07.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmAccountingConnection(ctx, params.connectionId));
    }),
);

/**
 * Rename, disable or re-enable a connection, or turn issuing on or off,
 * naming the version read. Issuing turns on only where the detail's
 * `can.enableWrites` allows (409 with the reason otherwise); 409
 * `CRM_STALE_VERSION` with the latest version.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, connectionId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAccountingConnectionUpdateBody);
        return jsonResponse(await updateCrmAccountingConnection(ctx, params.connectionId, body));
    }),
);
