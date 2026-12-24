/**
 * A page's stored content (GET; Islestone module A25), under `pm_pages.view`:
 * the validated projection of the last store, for a reader whose browser
 * cannot reach the collaboration server. The editor never reads it; a page the
 * caller cannot read is a 404.
 */
import type { NextRequest } from 'next/server';

import { getStoredPageContent } from '@/app-layer/usecases/pm/page-collaboration';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getStoredPageContent(ctx, params.pageId), { headers: { 'Cache-Control': 'no-store' } });
    }),
);
