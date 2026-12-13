import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { mapCrmImport } from '@/app-layer/usecases/crm/imports';
import { CrmImportMappingBody } from '@/app-layer/schemas/crm/import.schemas';

/**
 * Map the file's columns and plan every row: the dry run. Takes the version
 * the caller read; planning again discards earlier row decisions.
 */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmImportMappingBody);
        return jsonResponse(await mapCrmImport(ctx, params.importId, body));
    }),
);
