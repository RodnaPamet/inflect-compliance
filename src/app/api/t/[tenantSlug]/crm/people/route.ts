import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmPerson, listCrmPeople } from '@/app-layer/usecases/crm/people';
import { CrmPersonCreateBody, CrmPersonListQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * CRM people: the list the caller may see, and a new person, optionally at an
 * account. A contact detail is matched by its hash, never searched by value.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmPeople(ctx, CrmPersonListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.accounts_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmPersonCreateBody);
        return jsonResponse(await createCrmPerson(ctx, body), { status: 201 });
    }),
);
