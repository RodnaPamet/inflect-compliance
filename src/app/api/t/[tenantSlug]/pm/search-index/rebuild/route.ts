/**
 * Rebuild the workspace's PM search index now (Islestone module A11a;
 * Islestone's `admin/search-index/rebuild` route, sub-phase 2.7f, same
 * licensor): `pm_admin.manage`, a tight limit, audited. Answers 202 once the
 * job is queued; the nightly pass needs nobody. The usecase asks the module
 * gate and the key again.
 */
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { API_KEY_CREATE_LIMIT } from '@/lib/security/rate-limit';
import { requestSearchIndexRebuild } from '@/app-layer/usecases/pm/search-index';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (_req, _args, ctx) => jsonResponse(await requestSearchIndexRebuild(ctx), { status: 202 })),
    { rateLimit: { config: API_KEY_CREATE_LIMIT, scope: 'pm-search-index-rebuild' } },
);
