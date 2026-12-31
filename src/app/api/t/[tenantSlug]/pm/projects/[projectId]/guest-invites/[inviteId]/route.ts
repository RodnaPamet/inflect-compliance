/** Take back an invitation to the project that nobody has accepted (Islestone module 8.4g). One that opens another project too stays, without this one. */
import type { NextRequest } from 'next/server';

import { withdrawGuestInvitation } from '@/app-layer/usecases/pm/project-guests';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; inviteId: string }>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await withdrawGuestInvitation(ctx, params.projectId, params.inviteId));
    }),
);
