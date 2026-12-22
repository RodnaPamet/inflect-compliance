/**
 * One version's content, or the page's stored content as `current`: the
 * document and its Markdown in the reader's language (Islestone module A27a;
 * Islestone's route of the same path, sub-phase 4.1e, same licensor).
 * `pm_pages.view`; what the document names is resolved for the reader.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getPageVersionContent } from '@/app-layer/usecases/pm/page-version';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string; versionId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getPageVersionContent(ctx, params.pageId, params.versionId, exporterLocale(req)));
    }),
);
