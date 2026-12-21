import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmMigrationPage } from '@/app-layer/usecases/crm/migration';
import { CrmMigrationExportQuery } from '@/app-layer/schemas/crm/migration.schemas';

/**
 * CRM migration export, contract `inflect-crm-migration/1` (P13.1a): one page
 * of one kind, in id order after the cursor, as the caller may see it.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.import', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmMigrationExportQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await readCrmMigrationPage(ctx, query.kind, query.cursor ?? null, query.take));
    }),
);
