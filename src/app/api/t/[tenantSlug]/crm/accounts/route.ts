import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmAccount, listCrmAccounts } from '@/app-layer/usecases/crm/accounts';
import { CrmAccountCreateBody, CrmAccountListQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * CRM accounts (Inflect Business P03.2): the list the caller may see, and a
 * new account. A private account is its owner's alone; the usecases scope
 * every read. Replaces the P01 preview's synthetic list.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmAccounts(ctx, CrmAccountListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.accounts_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmAccountCreateBody);
        return jsonResponse(await createCrmAccount(ctx, body), { status: 201 });
    }),
);
