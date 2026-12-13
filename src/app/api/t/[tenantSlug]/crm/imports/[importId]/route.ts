import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmImport } from '@/app-layer/usecases/crm/imports';

/**
 * One import: its file's reading, mapping, suggested mapping and row counts.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmImport(ctx, params.importId));
    }),
);
