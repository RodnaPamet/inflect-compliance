/**
 * An export of a canvas's drawing, recorded (Islestone module A30c). The file is
 * drawn in the browser, so this answers its name and writes `PAGE_EXPORTED` with
 * its format, as the Markdown route does; whoever may read the canvas may export
 * it (`pm_pages.view`). A GET as that one is, so that it works too while the
 * module may only be read: taking a drawing along changes nothing in it.
 */
import type { NextRequest } from 'next/server';

import { CanvasExportSchema } from '@/app-layer/schemas/pm/canvas.schemas';
import { recordCanvasExport } from '@/app-layer/usecases/pm/page-export';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) =>
        jsonResponse(await recordCanvasExport(ctx, params.pageId, CanvasExportSchema.parse(Object.fromEntries(req.nextUrl.searchParams))), {
            headers: { 'Cache-Control': 'no-store' },
        }),
    ),
);
