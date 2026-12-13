import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { CrmAccountUpdateBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * One account's profile (identifiers, the people the caller may see, the
 * leads it came from), and a change to it naming the version it read.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmAccount(ctx, params.accountId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAccountUpdateBody);
        return jsonResponse(await updateCrmAccount(ctx, params.accountId, body));
    }),
);
