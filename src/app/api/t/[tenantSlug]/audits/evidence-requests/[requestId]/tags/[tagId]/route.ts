import { NextRequest } from 'next/server';
import { removeRequestTag } from '@/app-layer/usecases/evidence-request-tags';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; tagId: string };

/** Take a tag off a request (Infleqt Audit 4Uh). */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, tagId } = await params;
        await removeRequestTag(ctx, requestId, tagId);
        return jsonResponse({ removed: true });
    }),
);
