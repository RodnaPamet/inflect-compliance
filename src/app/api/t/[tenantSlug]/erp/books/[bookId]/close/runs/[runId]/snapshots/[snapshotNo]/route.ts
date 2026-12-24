import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCloseSnapshot } from '@/app-layer/usecases/erp/close/lock';

type Params = { tenantSlug: string; bookId: string; runId: string; snapshotNo: string };

/** One frozen snapshot and what changed since the one before (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, runId, snapshotNo } = await params;
        return jsonResponse(await getErpCloseSnapshot(ctx, bookId, runId, Number(snapshotNo)));
    }),
);
