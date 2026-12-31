import { NextRequest } from 'next/server';
import { previewImport } from '@/app-layer/usecases/audit-dataset-import';
import { AuditDatasetPreviewSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The first lines of a client's file and how it is probably to be read (Infleqt Audit 6b). Stores nothing. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, AuditDatasetPreviewSchema);
        return jsonResponse(await previewImport(ctx, body));
    }),
);
