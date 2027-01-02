/**
 * `/api/t/:slug/admin/dsar-requests/:id/exports/:exportId/discard` (F4 step
 * 7): a prepared export nobody will release is discarded, and its file deleted.
 */
import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { discardPersonExport } from '@/app-layer/usecases/person-export/person-exports';

type Params = { tenantSlug: string; id: string; exportId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.compliance_dsar_manage', async (_req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        return jsonResponse({ export: await discardPersonExport(ctx, exportId) });
    }),
);
