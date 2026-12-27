import { NextRequest } from 'next/server';
import { listAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { AuditDatasetRowsQuerySchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** A page of a complete dataset's lines, in the file's order (Infleqt Audit 6a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; datasetId: string }>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        const query = AuditDatasetRowsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listAuditDatasetLines(ctx, datasetId, query));
    }),
);
