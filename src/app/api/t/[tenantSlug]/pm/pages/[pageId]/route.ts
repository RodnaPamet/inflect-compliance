/**
 * One page: read with its tree, ancestors, first subpages and what the caller
 * may do on it (GET); rename (PATCH, `If-Match` required); delete with the
 * pages below it (DELETE). (Islestone module A24; Islestone's route of the
 * same path, sub-phase 4.1a, same licensor.)
 *
 * Keys: read under `pm_pages.view`, renamed under `.edit`, deleted under
 * `.delete`; the usecase asks the module gate and the key again. A page in an
 * invisible or deleted project, and a deleted page, is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deletePage, getPage, renamePage } from '@/app-layer/usecases/pm/page';
import { RenamePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; pageId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getPage(ctx, params.pageId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_pages.edit', async (req: NextRequest, { params }, ctx) => {
        const { title } = await parseJsonBody(req, RenamePageSchema);
        return jsonResponse(await renamePage(ctx, params.pageId, title, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_pages.delete', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deletePage(ctx, params.pageId));
    }),
);
