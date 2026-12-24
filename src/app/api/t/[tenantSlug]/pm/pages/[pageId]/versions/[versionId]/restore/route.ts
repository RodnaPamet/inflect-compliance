/**
 * Put a version's content back as a new change of the page, after recording
 * what it replaces (Islestone module A27a; Islestone's route of the same path,
 * sub-phase 4.1e, same licensor). `pm_pages.edit`; a person's act, sent to the
 * collaboration server, and 503 when it cannot be reached.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { restorePageVersion } from '@/app-layer/usecases/pm/page-version';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string; versionId: string }>('pm_pages.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await restorePageVersion(ctx, params.pageId, params.versionId));
    }),
);
