/**
 * GET /api/t/[tenantSlug]/admin/members/leaver-access?membershipId=…&membershipId=…
 *
 * What stops, and what goes on, when these members are removed or deactivated:
 * asked by the dialogs before either (owner decision 2026-12-29).
 */
import { previewMembersLeaving } from '@/app-layer/usecases/leaver-access-views';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.members', async (req, _routeArgs, ctx) =>
        jsonResponse(await previewMembersLeaving(ctx, new URL(req.url).searchParams.getAll('membershipId'))),
    ),
);
