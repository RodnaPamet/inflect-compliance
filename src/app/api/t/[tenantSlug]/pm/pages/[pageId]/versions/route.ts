/**
 * A page's versions, newest first, without their content (GET); save one of
 * the page as it is now, with an optional name (POST). (Islestone module A27a;
 * Islestone's route of the same path, sub-phase 4.1e, same licensor.) Read
 * under `pm_pages.view`, saved under `.edit`; a save is a person's act, sent to
 * the collaboration server, and 503 when it cannot be reached.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listPageVersions, savePageVersion } from '@/app-layer/usecases/pm/page-version';
import { SavePageVersionSchema } from '@/app-layer/schemas/pm/page.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; pageId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listPageVersions(ctx, params.pageId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_pages.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SavePageVersionSchema);
        return jsonResponse(await savePageVersion(ctx, params.pageId, input), { status: 201 });
    }),
);
