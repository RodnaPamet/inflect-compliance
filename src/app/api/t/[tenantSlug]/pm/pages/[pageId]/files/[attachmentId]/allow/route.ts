/**
 * "Allow this file" (Islestone module A32b; Islestone's
 * `pages/[pageId]/files/[attachmentId]/allow` route, sub-phase 4.4c, same licensor; its owner
 * decisions 462, 463 and 520): let a page's, or a page comment's, held file out, with
 * a reason. POST, `pm_admin.allow_files`, which the module's Owner alone holds;
 * a person's act, audited before the file changes. A 404 while the deployment's
 * `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { AllowFileSchema } from '@/app-layer/schemas/pm/file.schemas';
import { allowHeldFile } from '@/app-layer/usecases/pm/file-allow';
import { filesOfPage } from '@/app-layer/usecases/pm/page-attachment';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; pageId: string; attachmentId: string }>('pm_admin.allow_files', async (req: NextRequest, { params }, ctx) =>
            jsonResponse(await allowHeldFile(ctx, params.attachmentId, await parseJsonBody(req, AllowFileSchema), filesOfPage(params.pageId))),
        ),
    ),
);
