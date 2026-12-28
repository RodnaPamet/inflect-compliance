import { NextRequest } from 'next/server';
import { listDatasetRefusals } from '@/app-layer/usecases/audit-dataset-import';
import { AuditDatasetRefusalsQuerySchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The rows a refused import could not take, by kind of mistake and line by line (Infleqt Audit 6b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; datasetId: string }>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        const query = AuditDatasetRefusalsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listDatasetRefusals(ctx, datasetId, query));
    }),
);
