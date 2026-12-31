/**
 * Archive a project's PM checklist, which then starts no record, or restore it
 * (`{ archived }`); it is never deleted. (Islestone module A33a; Islestone's
 * `archive` and `restore` routes of the same path, sub-phase 4.5a, same licensor.)
 *
 * Key: `pm_checklists.manage`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setChecklistArchived } from '@/app-layer/usecases/pm/checklist';
import { ArchiveChecklistSchema } from '@/app-layer/schemas/pm/checklist.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; checklistId: string }>('pm_checklists.manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await setChecklistArchived(ctx, params.projectId, params.checklistId, (await parseJsonBody(req, ArchiveChecklistSchema)).archived));
    }),
);
