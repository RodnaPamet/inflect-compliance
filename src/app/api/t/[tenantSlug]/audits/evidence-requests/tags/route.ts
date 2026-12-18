/**
 * GET /api/t/[tenantSlug]/audits/evidence-requests/tags — the tags this
 * workspace's requests carry (Infleqt Audit 4Uh), most used first: what the
 * tag field offers and the list filters by. Firm side only.
 */
import { NextRequest } from 'next/server';
import { listWorkspaceRequestTags } from '@/app-layer/usecases/evidence-request-tags';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listWorkspaceRequestTags(ctx));
    }),
);
