import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { linkCrmPersonToAccount } from '@/app-layer/usecases/crm/accounts';
import { CrmAccountPersonBody } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * Put a person the caller may see at an account. The same pair twice is one
 * link.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, accountId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmAccountPersonBody);
        return jsonResponse(await linkCrmPersonToAccount(ctx, params.accountId, body));
    }),
);
