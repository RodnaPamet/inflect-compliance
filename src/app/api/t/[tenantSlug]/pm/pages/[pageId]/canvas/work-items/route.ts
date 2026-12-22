/**
 * "Create work items" from a canvas's shapes: one item a shape, all or nothing
 * (Islestone module A30a; Islestone's route of the same path, sub-phase 4.2c,
 * same licensor; its owner decision 393). Under `pm_work_items.create`; the
 * usecase also asks `pm_pages.edit` on the canvas and `pm_projects.view`.
 */
import type { NextRequest } from 'next/server';

import { CreateCanvasWorkItemsSchema } from '@/app-layer/schemas/pm/canvas.schemas';
import { createWorkItemsFromCanvas } from '@/app-layer/usecases/pm/canvas-work-items';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_work_items.create', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreateCanvasWorkItemsSchema);
        return jsonResponse(await createWorkItemsFromCanvas(ctx, params.pageId, input), { status: 201 });
    }),
);
