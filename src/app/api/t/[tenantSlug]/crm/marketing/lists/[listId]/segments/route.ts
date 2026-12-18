import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmSegment, listCrmSegments } from '@/app-layer/usecases/crm/marketing-segments';
import { CrmSegmentCreateBody, CrmSegmentListQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/** A list's segments, by name (P09.1). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listCrmSegments(ctx, params.listId, CrmSegmentListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Save a segment of the list; rules that do not read are 400 `CRM_SEGMENT_RULES_INVALID`. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmSegmentCreateBody);
        return jsonResponse(await createCrmSegment(ctx, params.listId, body), { status: 201 });
    }),
);
