/**
 * The public link of a project's roadmap (Islestone module 8.4e): POST makes it, in the place of
 * the one there is, and answers its address this once; DELETE ends it. Both ask
 * `pm_projects.manage_members` and a signed-in person; the use case asks again, and asks
 * what the caller sees.
 */
import type { NextRequest } from 'next/server';

import { MakePublicLinkSchema } from '@/app-layer/schemas/pm/public-link.schemas';
import { endPublicLink, makePublicLink } from '@/app-layer/usecases/pm/public-link';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.manage_members', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, MakePublicLinkSchema);
        // The one answer that holds the address: no cache keeps it.
        return jsonResponse(await makePublicLink(ctx, { projectId: params.projectId }, input), { status: 201, headers: { 'Cache-Control': 'no-store' } });
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => jsonResponse(await endPublicLink(ctx, { projectId: params.projectId }))),
);
