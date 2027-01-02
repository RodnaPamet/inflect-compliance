import { NextRequest } from 'next/server';
import { listMarginComparisons } from '@/app-layer/usecases/audit-inventory-margin-compare';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** The margins of earlier audits a margin can be compared with (Infleqt Audit 8d). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return jsonResponse(await listMarginComparisons(ctx, runId));
    }),
);
