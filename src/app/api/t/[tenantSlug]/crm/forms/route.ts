import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmIntakeForm, listCrmIntakeForms } from '@/app-layer/usecases/crm/intake-forms';
import { CrmIntakeFormCreateBody, CrmIntakeFormListQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * The workspace's intake forms, and a new draft form.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.forms_manage', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse({ items: await listCrmIntakeForms(ctx, CrmIntakeFormListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))) });
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.forms_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmIntakeFormCreateBody);
        return jsonResponse(await createCrmIntakeForm(ctx, body), { status: 201 });
    }),
);
