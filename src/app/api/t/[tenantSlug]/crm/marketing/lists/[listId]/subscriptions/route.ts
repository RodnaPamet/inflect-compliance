import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { addCrmListSubscriptions, listCrmListSubscriptions } from '@/app-layer/usecases/crm/marketing-lists';
import { CrmListSubscriptionAddBody, CrmListSubscriptionListQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/** The people on a list, newest first, with the contact basis on record when each was added (P09.1). A private person is never named. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await listCrmListSubscriptions(ctx, params.listId, CrmListSubscriptionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))),
        );
    }),
);

/**
 * Put named people on a list, each answered ADDED, EXISTING or EXCLUDED with
 * a code, and with their consent for the list's purpose now: being on a list
 * sends nothing by itself.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmListSubscriptionAddBody);
        return jsonResponse(await addCrmListSubscriptions(ctx, params.listId, body));
    }),
);
