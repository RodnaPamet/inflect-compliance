import { NextRequest } from 'next/server';
import { unlinkRelatedRequest } from '@/app-layer/usecases/evidence-request-relations';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; otherId: string };

/** Unrelate two requests, from either side (Infleqt Audit 4Uo). */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, otherId } = await params;
        return jsonResponse(await unlinkRelatedRequest(ctx, requestId, otherId));
    }),
);
