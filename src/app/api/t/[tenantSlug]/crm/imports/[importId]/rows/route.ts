import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmImportRows } from '@/app-layer/usecases/crm/imports';
import { CrmImportRowListQuery } from '@/app-layer/schemas/crm/import.schemas';

/**
 * The rows of an import, as previewed: each row's values, plan, reason and
 * the records it would match or that are suggested, in file order.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const query = CrmImportRowListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmImportRows(ctx, params.importId, query));
    }),
);
