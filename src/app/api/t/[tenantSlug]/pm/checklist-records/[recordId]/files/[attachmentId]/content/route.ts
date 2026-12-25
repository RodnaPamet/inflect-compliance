/**
 * The local store's download of a checklist record's evidence (Islestone module
 * A32d; the evidence arm of Islestone's route, sub-phase 4.5b, same licensor).
 * GET, `pm_checklists.view`, with the token the download redirect wrote: this
 * person's, for this file, five minutes old at most. A 404 while the deployment's
 * `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileContentQuerySchema } from '@/app-layer/schemas/pm/file.schemas';
import { readAttachmentContent } from '@/app-layer/usecases/pm/attachment';
import { filesOfChecklistRecord } from '@/app-layer/usecases/pm/checklist-evidence';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileResponse, whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; attachmentId: string }>('pm_checklists.view', async (req: NextRequest, { params }, ctx) => {
            const { token } = FileContentQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            return fileResponse(await readAttachmentContent(ctx, params.attachmentId, token, filesOfChecklistRecord(params.recordId)));
        }),
    ),
);
