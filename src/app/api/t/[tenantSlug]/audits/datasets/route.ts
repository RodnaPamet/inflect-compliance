import { NextRequest } from 'next/server';
import { listAuditDatasets } from '@/app-layer/usecases/audit-datasets';
import { startImport } from '@/app-layer/usecases/audit-dataset-import';
import { AuditDatasetListQuerySchema, AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The client data imported for one audit, attempts included (Infleqt Audit 6a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = AuditDatasetListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listAuditDatasets(ctx, query));
    }),
);

/** Import a client's file, read as the auditor said (Infleqt Audit 6b). Answers once it is queued. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, AuditDatasetStartSchema);
        return jsonResponse(await startImport(ctx, body), { status: 201 });
    }),
);
