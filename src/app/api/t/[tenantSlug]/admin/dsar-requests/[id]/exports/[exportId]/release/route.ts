/**
 * `/api/t/:slug/admin/dsar-requests/:id/exports/:exportId/release` (F4 step
 * 7): a second person, or the preparer where an owner allows it, releases an
 * export and receives its one-time link, shown once.
 */
import { NextRequest } from 'next/server';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import { requirePermission } from '@/lib/security/permission-middleware';
import { releasePersonExport } from '@/app-layer/usecases/person-export/person-exports';

type Params = { tenantSlug: string; id: string; exportId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>('admin.compliance_dsar_manage', async (req: NextRequest, { params }, ctx) => {
        const { exportId } = await params;
        const released = await releasePersonExport(ctx, exportId);
        return jsonResponse({ export: released.export, url: `${publicBaseUrl(req)}/api/dsar-export/${released.token}` });
    }),
);
