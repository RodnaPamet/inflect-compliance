/**
 * One PM saved view: read (GET), change (PATCH) and delete (DELETE).
 * (Islestone module A5a; Islestone's route of the same path, same licensor.)
 *
 * Keys: `pm_views.view` reads; `pm_views.edit` changes and deletes. Only the
 * creator changes a view; a module Admin (`pm_admin.manage`) may delete
 * another person's shared view, audited as moderation. Both are decided in
 * the usecase, a refusal audited.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteSavedView, getSavedView, updateSavedView } from '@/app-layer/usecases/pm/saved-view';
import { UpdateSavedViewSchema } from '@/app-layer/schemas/pm/saved-view.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; viewId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_views.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getSavedView(ctx, params.viewId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_views.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateSavedViewSchema);
        return jsonResponse(await updateSavedView(ctx, params.viewId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_views.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteSavedView(ctx, params.viewId));
    }),
);
