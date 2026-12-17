import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmMailThreads } from '@/app-layer/usecases/crm/mail-threads';
import { CrmMailThreadListQuery } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * The inbox conversations the caller may see (P08.2): those of the
 * mailboxes that name them, shared, and private too for a reviewer of
 * private mail. Newest activity first; `view` chooses the inbox, the
 * caller's own, the unassigned, private review, closed or all.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmMailThreads(ctx, CrmMailThreadListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);
