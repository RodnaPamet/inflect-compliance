import { NextRequest } from 'next/server';
import { listAuditDatasets } from '@/app-layer/usecases/audit-datasets';
import { AuditDatasetListQuerySchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The client data imported for one audit, attempts included (Infleqt Audit 6a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = AuditDatasetListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listAuditDatasets(ctx, query));
    }),
);
