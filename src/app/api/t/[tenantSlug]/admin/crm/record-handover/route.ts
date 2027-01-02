import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmRecordHandoverBody } from '@/app-layer/schemas/crm/record-handover.schemas';
import { handOverCrmRecords, listCrmDepartedOwners } from '@/app-layer/usecases/crm/record-handover';

/** The former members who still own private CRM records, with counts (no record is named). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmDepartedOwners(ctx));
    }),
);

/**
 * A sales manager in person hands one batch of a departed owner's private
 * records to another member; the answer says whether more remains.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmRecordHandoverBody);
        return jsonResponse(await handOverCrmRecords(ctx, body));
    }),
);
