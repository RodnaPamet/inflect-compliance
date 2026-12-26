import { NextRequest } from 'next/server';
import { deleteAuditDataset, getAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; datasetId: string };

/** One import of client data: what it holds, or why it stopped (Infleqt Audit 6a). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        return jsonResponse(await getAuditDataset(ctx, datasetId));
    }),
);

/** Remove an attempt, or delete a complete dataset; the usecase asks `audits.manage` for the second. */
export const DELETE = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        return jsonResponse(await deleteAuditDataset(ctx, datasetId));
    }),
);
