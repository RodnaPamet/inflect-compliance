/**
 * The PM module's saved views: list the views the caller can see (GET;
 * `?projectId=` one project's, `?scope=workspace` the workspace page's,
 * `?scope=all` every scope) and save one (POST). (Islestone module A5a;
 * Islestone's route of the same path, same licensor.)
 *
 * Keys: `pm_views.view` reads, `pm_views.create` saves; sharing needs
 * `pm_views.share`, decided in the usecase (a refusal audited). The usecase
 * asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createSavedView, listSavedViews } from '@/app-layer/usecases/pm/saved-view';
import { CreateSavedViewSchema, ListSavedViewsQuerySchema } from '@/app-layer/schemas/pm/saved-view.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_views.view', async (req: NextRequest, _args, ctx) => {
        const query = ListSavedViewsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        const scope = query.projectId ?? (query.scope === 'all' ? undefined : null);
        return jsonResponse(await listSavedViews(ctx, scope));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_views.create', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateSavedViewSchema);
        return jsonResponse(await createSavedView(ctx, input), { status: 201 });
    }),
);
