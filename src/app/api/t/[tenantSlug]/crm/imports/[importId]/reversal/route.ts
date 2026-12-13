import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { reverseCrmImport } from '@/app-layer/usecases/crm/import-commit';
import { CrmImportReversalBody } from '@/app-layer/schemas/crm/import.schemas';

/**
 * Reverse an import from its journal, keeping every record changed since and
 * every withdrawal. Starting takes the version the caller read; calling again
 * carries on a reversal already begun.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmImportReversalBody);
        return jsonResponse(await reverseCrmImport(ctx, params.importId, body));
    }),
);
