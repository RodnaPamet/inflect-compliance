/**
 * Take one file from a result's evidence (Islestone module A32d; Islestone's route
 * of the same path, sub-phase 4.5b, same licensor). DELETE,
 * `pm_checklists.record`, a person, while the record is Started and the section
 * not signed; the purge deletes the file 30 days later. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { removeCheckResultEvidence } from '@/app-layer/usecases/pm/checklist-evidence';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; checkId: string; attachmentId: string }>('pm_checklists.record', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await removeCheckResultEvidence(ctx, params.recordId, params.checkId, params.attachmentId)),
        ),
    ),
);
