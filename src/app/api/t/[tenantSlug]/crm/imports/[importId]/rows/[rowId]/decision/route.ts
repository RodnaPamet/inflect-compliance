import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { decideCrmImportRow } from '@/app-layer/usecases/crm/imports';
import { CrmImportDecisionBody } from '@/app-layer/schemas/crm/import.schemas';

/**
 * A person's identity decision on a row that waits: create, merge into a
 * suggested record, the same as an earlier row, or skip. The same decision
 * twice is one.
 */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string, rowId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmImportDecisionBody);
        return jsonResponse(await decideCrmImportRow(ctx, params.importId, params.rowId, body));
    }),
);
