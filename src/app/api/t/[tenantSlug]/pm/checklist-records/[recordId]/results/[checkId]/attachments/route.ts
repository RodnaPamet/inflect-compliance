/**
 * A check's evidence on one record, oldest first, and whether the reader may
 * change it now (Islestone module A32d; Islestone's route of the same path,
 * sub-phase 4.5b, same licensor). GET, `pm_checklists.view`. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { listCheckResultEvidence } from '@/app-layer/usecases/pm/checklist-evidence';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string; recordId: string; checkId: string }>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) =>
            jsonResponse(await listCheckResultEvidence(ctx, params.recordId, params.checkId)),
        ),
    ),
);
