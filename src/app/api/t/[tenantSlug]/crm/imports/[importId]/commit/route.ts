import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { commitCrmImport } from '@/app-layer/usecases/crm/import-commit';
import { CrmImportCommitBody } from '@/app-layer/schemas/crm/import.schemas';

/**
 * Commit the rows that are ready, in chunks, for as long as one request
 * allows. Safe to repeat: each row is committed once, so a caller resumes by
 * calling again until the import says it is done.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmImportCommitBody);
        return jsonResponse(await commitCrmImport(ctx, params.importId, body));
    }),
);
