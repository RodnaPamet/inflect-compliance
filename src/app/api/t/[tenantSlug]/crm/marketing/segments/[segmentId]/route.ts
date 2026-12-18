import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmSegment, updateCrmSegment } from '@/app-layer/usecases/crm/marketing-segments';
import { CrmSegmentUpdateBody } from '@/app-layer/schemas/crm/marketing.schemas';

/** One segment (P09.1). `rules` is null when the stored rules no longer read. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, segmentId: string }>('crm.campaigns_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmSegment(ctx, params.segmentId));
    }),
);

/** Rename a segment, change its rules or archive it, naming the version read. Archiving is refused while a campaign uses it. */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, segmentId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmSegmentUpdateBody);
        return jsonResponse(await updateCrmSegment(ctx, params.segmentId, body));
    }),
);
