import { NextRequest } from 'next/server';
import { prepareFinding } from '@/app-layer/usecases/finding-review';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/**
 * Prepare a finding for the audit team's review (#6036): DRAFT → PREPARED.
 * Audit fieldwork; the usecase asks the floor and the state.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { id } = await params;
        return jsonResponse(await prepareFinding(ctx, id));
    }),
);
