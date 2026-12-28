import { NextRequest } from 'next/server';
import { summariseAuditDatasetAgain } from '@/app-layer/usecases/audit-dataset-summaries';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; datasetId: string };

/** Have the summaries of imported client data made again after every try failed (Infleqt Audit 6d); the usecase asks `audits.manage`. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        return jsonResponse(await summariseAuditDatasetAgain(ctx, datasetId));
    }),
);
