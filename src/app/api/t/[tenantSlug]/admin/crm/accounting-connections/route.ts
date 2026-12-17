import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmAccountingConnectionCreateBody, CrmAccountingConnectionListQuery } from '@/app-layer/schemas/crm/accounting.schemas';
import { createCrmAccountingConnection, listCrmAccountingConnections } from '@/app-layer/usecases/crm/accounting-connections';

/** The workspace's accounting connections, in use first (P07.2). A finance reviewer's, never a key's. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmAccountingConnectionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmAccountingConnections(ctx, query));
    }),
);

/** Finance connects a book: a provider and a name. It starts unchecked, with issuing off; it holds no credential. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmAccountingConnectionCreateBody);
        return jsonResponse(await createCrmAccountingConnection(ctx, body), { status: 201 });
    }),
);
