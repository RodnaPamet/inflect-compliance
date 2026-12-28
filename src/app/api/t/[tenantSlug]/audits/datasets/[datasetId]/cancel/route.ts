import { NextRequest } from 'next/server';
import { cancelAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; datasetId: string };

/** Stop an import of client data that waits or runs (Infleqt Audit 6c). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (_req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        return jsonResponse(await cancelAuditDataset(ctx, datasetId));
    }),
);
