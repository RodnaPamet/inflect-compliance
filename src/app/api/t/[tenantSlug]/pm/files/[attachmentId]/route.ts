/**
 * Read one file (Islestone module A31b; Islestone's `files/[attachmentId]`
 * route, sub-phase 4.4b, same licensor; its owner decisions 454 and 463).
 * GET, `pm_work_items.view`; the usecase asks the file's own item or comment.
 *
 *   - `?as=download` (the default): a redirect to a link that lives five
 *     minutes, the store's own or the local store's route with a token of this
 *     person's.
 *   - `?as=preview` and `?as=thumbnail`: the bytes, streamed through the app in
 *     a sandbox, never the original image.
 *
 * A file still being checked is a 409, a held one a 403, one that is not the
 * reader's to see a 404. A 404 while the deployment's `PM_FILES` is closed.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { FileReadQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; attachmentId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
            const { as } = FileReadQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            const read = await readAttachmentFile(ctx, params.attachmentId, as);
            if (read.kind === 'stream') return fileResponse(read);
            const location =
                read.kind === 'link'
                    ? read.url
                    : `/api/t/${encodeURIComponent(params.tenantSlug)}/pm/files/${encodeURIComponent(params.attachmentId)}/content?token=${encodeURIComponent(read.token)}`;
            // The link holds a credential: kept in no cache, and sent on to nobody as a referrer.
            return new NextResponse(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
        }),
    ),
);
