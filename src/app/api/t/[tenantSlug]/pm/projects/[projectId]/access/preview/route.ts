/**
 * What a change of who can see a project would end (Islestone module 8.4d), before
 * anybody makes it. It changes nothing; it is a POST because it names people.
 *
 * It takes `pm_projects.view`, since whoever is in a project may leave it, and the use
 * case asks what the act asks.
 */
import type { NextRequest } from 'next/server';

import { PreviewProjectAccessSchema } from '@/app-layer/schemas/pm/project-access.schemas';
import { previewProjectAccess } from '@/app-layer/usecases/pm/project-access';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await previewProjectAccess(ctx, params.projectId, await parseJsonBody(req, PreviewProjectAccessSchema)));
    }),
);
