import { NextRequest } from 'next/server';
import { listImportSources } from '@/app-layer/usecases/audit-dataset-import';
import { AuditDatasetSourcesQuerySchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The client's files on one audit's accepted requests, which may be imported (Infleqt Audit 6b). */
export const GET = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const query = AuditDatasetSourcesQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listImportSources(ctx, query));
    }),
);
