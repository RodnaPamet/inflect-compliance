import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { pauseCrmImport, resumeCrmImport } from '@/app-layer/usecases/crm/imports';
import { CrmImportStatusBody } from '@/app-layer/schemas/crm/import.schemas';

/**
 * Pause a commit, or resume one paused. Takes the version the caller read.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const { action, expectedVersion } = await parseJsonBody(req, CrmImportStatusBody);
        const batch =
            action === 'PAUSE'
                ? await pauseCrmImport(ctx, params.importId, { expectedVersion })
                : await resumeCrmImport(ctx, params.importId, { expectedVersion });
        return jsonResponse(batch);
    }),
);
