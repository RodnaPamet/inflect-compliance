import { NextRequest } from 'next/server';
import { reviewFinding } from '@/app-layer/usecases/finding-review';
import { parseJsonBody } from '@/lib/validation/route';
import { ReviewFindingSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Review a prepared finding (#6036): approve it (REVIEWED) or return it to its
 * preparer (DRAFT) with notes. Audit fieldwork; never the preparer or the
 * assignee, which the usecase refuses with an `AUTHZ_DENIED` row.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        const body = await parseJsonBody(req, ReviewFindingSchema);
        return jsonResponse(await reviewFinding(ctx, id, body));
    }),
);
