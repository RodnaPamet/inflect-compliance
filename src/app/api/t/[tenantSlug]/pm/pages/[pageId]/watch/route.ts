/**
 * Watching a page: whether the caller watches it and how many do (GET), watch
 * it (PUT), stop watching (DELETE). Anyone who may read the page. (Islestone
 * module A26a; Islestone's route of the same path, sub-phase 4.1c, same
 * licensor.) Under `pm_pages.view`; the usecase asks the module gate, the key
 * and the page's visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getPageWatch, unwatchPage, watchPage } from '@/app-layer/usecases/pm/page-links';

type Params = { tenantSlug: string; pageId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getPageWatch(ctx, params.pageId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await watchPage(ctx, params.pageId));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await unwatchPage(ctx, params.pageId));
    }),
);
