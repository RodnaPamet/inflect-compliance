import { getTenantCtx } from '@/app-layer/context';
import { confirmPmAccess } from '@/app-layer/usecases/pm/access';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/**
 * Whether this workspace and caller may reach the PM module right now. The
 * context builder asks the module gate before anything else, so a workspace
 * without the grant gets a 404. The module frame asks this before showing a
 * page the browser restored from a cache.
 */
export const GET = withApiErrorHandling(async (req, { params }: { params: Promise<{ tenantSlug: string }> }) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse(await confirmPmAccess(ctx));
});
