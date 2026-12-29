/**
 * The guests of a project (Islestone module 8.4g): every reader of the project is told who
 * they are, and whoever may invite is also told their addresses and which invitations wait.
 */
import type { NextRequest } from 'next/server';

import { getProjectGuests } from '@/app-layer/usecases/pm/project-guests';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getProjectGuests(ctx, params.projectId))),
);
