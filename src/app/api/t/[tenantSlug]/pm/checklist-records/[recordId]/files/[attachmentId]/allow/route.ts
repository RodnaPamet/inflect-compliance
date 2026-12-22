/**
 * "Allow this file" for a checklist record's evidence (Islestone module A32d;
 * Islestone's owner decisions 462, 463 and 520, same licensor): let a held file
 * out, with a reason. POST, `pm_admin.allow_files`, which the module's Owner alone
 * holds; a person's act, audited before the file changes. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { AllowFileSchema } from '@/app-layer/schemas/pm/file.schemas';
import { filesOfChecklistRecord } from '@/app-layer/usecases/pm/checklist-evidence';
import { allowHeldFile } from '@/app-layer/usecases/pm/file-allow';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; attachmentId: string }>('pm_admin.allow_files', async (req: NextRequest, { params }, ctx) =>
            jsonResponse(await allowHeldFile(ctx, params.attachmentId, await parseJsonBody(req, AllowFileSchema), filesOfChecklistRecord(params.recordId))),
        ),
    ),
);
