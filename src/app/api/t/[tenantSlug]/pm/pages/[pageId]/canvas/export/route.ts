/**
 * An export of a canvas's drawing, recorded (Islestone module A30c). The file is
 * drawn in the browser, so this answers its name and writes `PAGE_EXPORTED` with
 * its format, as the Markdown route does; whoever may read the canvas may export
 * it (`pm_pages.view`).
 */
import type { NextRequest } from 'next/server';

import { CanvasExportSchema } from '@/app-layer/schemas/pm/canvas.schemas';
import { recordCanvasExport } from '@/app-layer/usecases/pm/page-export';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) =>
        jsonResponse(await recordCanvasExport(ctx, params.pageId, await parseJsonBody(req, CanvasExportSchema)), { status: 201 }),
    ),
);
