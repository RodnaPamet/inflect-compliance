import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmPerson, updateCrmPerson } from '@/app-layer/usecases/crm/people';
import { CrmPersonUpdateBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * One person and the accounts the caller may see them at, and a change naming
 * the version it read.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, personId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmPerson(ctx, params.personId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, personId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmPersonUpdateBody);
        return jsonResponse(await updateCrmPerson(ctx, params.personId, body));
    }),
);
