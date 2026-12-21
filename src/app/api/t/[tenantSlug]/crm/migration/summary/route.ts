import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmMigrationSummary } from '@/app-layer/usecases/crm/migration';

/**
 * CRM migration summary, contract `inflect-crm-migration/1` (P13.1a): the
 * reconciliation figures, counted by the database under the export's own
 * visibility, for a client to compare with what it received.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.import', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await readCrmMigrationSummary(ctx));
    }),
);
