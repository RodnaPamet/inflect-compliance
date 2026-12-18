import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { listCrmSuppressions, recordCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { CrmSuppressionListQuery, CrmSuppressionRecordBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * The suppression facts, newest first, each with whether it is the one that
 * decides for its address (P09.1); `current=true` for the stops in force. A
 * marketer's or a sales manager's, in person; addresses are shown only as
 * their first letter and domain.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const q = CrmSuppressionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmSuppressions(ctx, { currentOnly: q.current === 'true', cursor: q.cursor, limit: q.limit }));
    }),
);

/**
 * Stop every campaign reaching an address. Anybody who reads CRM may: it
 * only takes away. An address already stopped answers the stop in force
 * (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmSuppressionRecordBody);
        const result = await recordCrmSuppression(ctx, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
