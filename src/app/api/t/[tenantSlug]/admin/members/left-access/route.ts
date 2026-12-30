/**
 * GET /api/t/[tenantSlug]/admin/members/left-access
 *
 * The keys and links that people who are no members any more made here, and
 * that still work. Each is stopped through its own revoke act.
 */
import { listLeftBehindAccess } from '@/app-layer/usecases/leaver-access-views';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.members', async (_req, _routeArgs, ctx) => jsonResponse(await listLeftBehindAccess(ctx))),
);
