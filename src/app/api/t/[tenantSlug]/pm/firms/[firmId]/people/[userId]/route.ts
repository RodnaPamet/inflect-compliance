/** Say that a person is from this firm, in place of the one they were from, or from none (Islestone module 8.4h; `pm_projects.manage_members`). */
import type { NextRequest } from 'next/server';

import { putPersonInFirm, takePersonOutOfFirm } from '@/app-layer/usecases/pm/firms';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; firmId: string; userId: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => jsonResponse(await putPersonInFirm(ctx, params.firmId, params.userId))),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => jsonResponse(await takePersonOutOfFirm(ctx, params.firmId, params.userId))),
);
