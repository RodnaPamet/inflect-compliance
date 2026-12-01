import { NextRequest } from 'next/server';
import { unlinkEvidenceFromRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; requestId: string; evidenceId: string };

/** A requestee unlinks evidence from an open or returned request (#6038). The evidence itself stays. */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('evidence.upload', async (_req: NextRequest, { params }, ctx) => {
        const { requestId, evidenceId } = await params;
        return jsonResponse(await unlinkEvidenceFromRequest(ctx, requestId, evidenceId));
    }),
);
