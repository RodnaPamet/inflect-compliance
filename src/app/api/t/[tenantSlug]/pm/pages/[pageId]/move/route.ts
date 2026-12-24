/**
 * Move a page with the pages below it (POST): to a new parent and a place, in
 * its own tree or another; `If-Match` optional. (Islestone module A24;
 * Islestone's route of the same path, sub-phase 4.1a, same licensor.) Under
 * `pm_pages.edit`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { movePage } from '@/app-layer/usecases/pm/page';
import { MovePageSchema } from '@/app-layer/schemas/pm/page.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, MovePageSchema);
        return jsonResponse(await movePage(ctx, params.pageId, input, expectedVersionFrom(req)));
    }),
);
