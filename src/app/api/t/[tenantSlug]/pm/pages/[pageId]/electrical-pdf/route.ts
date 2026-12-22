/**
 * An electrical design's documentation pack PDF (Islestone module A34j; Islestone's
 * route of the same path, sub-phase 4.6g, same licensor).
 *
 *   - GET, `pm_pages.view`: the live PDF, whether it is stale, and whether the reader
 *     may ask for one. It is downloaded through `../files/[attachmentId]`.
 *   - POST, `pm_pages.edit`: a person asks for one; 202, the worker draws it.
 *
 * Both 404 while the deployment's `PM_FILES` is closed, and for a page that is no
 * electrical design; 409 while the workspace's setting is off.
 */
import type { NextRequest } from 'next/server';

import { getElectricalPackPdf, requestElectricalPackPdf } from '@/app-layer/usecases/pm/electrical-pack-pdf';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getElectricalPackPdf(ctx, params.pageId))),
    ),
);

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.edit', async (_req: NextRequest, { params }, ctx) => jsonResponse(await requestElectricalPackPdf(ctx, params.pageId), { status: 202 })),
    ),
);
