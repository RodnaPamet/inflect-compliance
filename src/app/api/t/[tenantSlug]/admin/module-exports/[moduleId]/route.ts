import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';

/**
 * A workspace owner's export of a module's records (Inflect Business P12.2a),
 * a Platform route beside the module's own, so it answers while the module's
 * routes are refused: during a lapse, a suspension, and the exit window after
 * the organization's right ends.
 *
 *   GET …/admin/module-exports/:moduleId                 whether an export is open, and its kinds
 *   GET …/admin/module-exports/:moduleId?kind=…&cursor=… one page of one kind
 *
 * `admin.tenant_lifecycle` (the workspace's owner); the usecase refuses an
 * API key, an agent and a job, and asks the commercial term again on every page.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; moduleId: string }>(
        'admin.tenant_lifecycle',
        async (req: NextRequest, { params }, ctx) => {
            const kind = req.nextUrl.searchParams.get('kind');
            if (kind === null) return jsonResponse(await readModuleExportStatus(ctx, params.moduleId));
            const cursor = req.nextUrl.searchParams.get('cursor');
            return jsonResponse(await exportModuleRecordsPage(ctx, params.moduleId, kind, cursor));
        },
    ),
);
