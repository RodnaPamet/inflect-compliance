import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmMarketingList, updateCrmMarketingList } from '@/app-layer/usecases/crm/marketing-lists';
import { CrmMarketingListUpdateBody } from '@/app-layer/schemas/crm/marketing.schemas';

/** One marketing list, with how many people are on it (P09.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmMarketingList(ctx, params.listId));
    }),
);

/**
 * Rename a list, change its default language or archive it, naming the
 * version read (409 `CRM_STALE_VERSION`). Its purpose and channel never
 * change; archiving is final and refused while a campaign uses the list.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMarketingListUpdateBody);
        return jsonResponse(await updateCrmMarketingList(ctx, params.listId, body));
    }),
);
