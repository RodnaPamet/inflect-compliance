import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmImportKeptRecords } from '@/app-layer/usecases/crm/import-commit';
import { CrmImportKeptQuery } from '@/app-layer/schemas/crm/import.schemas';

/**
 * The records a reversal kept because somebody changed them since, for
 * review. A record the caller cannot see is listed without its name.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const query = CrmImportKeptQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse({ items: await listCrmImportKeptRecords(ctx, params.importId, query) });
    }),
);
