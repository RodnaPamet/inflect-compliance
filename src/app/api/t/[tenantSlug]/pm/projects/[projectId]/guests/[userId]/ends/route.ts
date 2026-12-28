/** What ending a guest's access to the project would end, asked before the button is pressed (Islestone module 8.4g). */
import type { NextRequest } from 'next/server';

import { previewGuestEnd } from '@/app-layer/usecases/pm/project-guests';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; userId: string }>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await previewGuestEnd(ctx, params.projectId, params.userId));
    }),
);
