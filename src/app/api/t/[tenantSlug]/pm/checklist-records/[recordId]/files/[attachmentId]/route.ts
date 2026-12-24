/**
 * Read one evidence file of a checklist record (Islestone module A32d; the
 * evidence arm of Islestone's `files/[attachmentId]` route, sub-phase 4.5b, same
 * licensor). GET, `pm_checklists.view`; `?as=` and every answer are the item's file
 * route's. A file of another record, an item or a page is a 404 here. A 404 while
 * the deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileReadQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { filesOfChecklistRecord } from '@/app-layer/usecases/pm/checklist-evidence';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileReadResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; attachmentId: string }>('pm_checklists.view', async (req: NextRequest, { params }, ctx) => {
            const { as } = FileReadQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            const read = await readAttachmentFile(ctx, params.attachmentId, as, filesOfChecklistRecord(params.recordId));
            return fileReadResponse(read, `/api/t/${encodeURIComponent(params.tenantSlug)}/pm/checklist-records/${encodeURIComponent(params.recordId)}/files/${encodeURIComponent(params.attachmentId)}/content`);
        }),
    ),
);
