/**
 * The people a page's body has recorded as mentioned: the person chips'
 * authority, a mention node naming anyone else shown as plain text. (Islestone
 * module A26a; Islestone's route of the same path, sub-phase 4.1c, same
 * licensor.) Under `pm_pages.view`; the usecase asks the module gate, the key
 * and the page's visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getPageMentions } from '@/app-layer/usecases/pm/page-links';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getPageMentions(ctx, params.pageId));
    }),
);
