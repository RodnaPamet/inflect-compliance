/**
 * One guest of a project (Islestone module 8.4g). PATCH gives them another level, and
 * they are told by email. DELETE ends their access at once; with their last project they
 * leave the workspace.
 */
import type { NextRequest } from 'next/server';

import { ChangeGuestLevelSchema } from '@/app-layer/schemas/pm/project-guests.schemas';
import { changeGuestLevel, endGuestAccess } from '@/app-layer/usecases/pm/project-guests';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import type { GuestEnded, GuestLevelChanged } from '@/lib/pm/guests/types';
import { mailGuestNews } from '@/lib/pm/server/guest-news.server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

type Args = { tenantSlug: string; projectId: string; userId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Args>('pm_projects.manage_members', async (req: NextRequest, { params }, ctx) => {
        const { level } = await parseJsonBody(req, ChangeGuestLevelSchema);
        const { news, guests } = await changeGuestLevel(ctx, params.projectId, params.userId, level);
        const emailSent = news !== null && (await mailGuestNews(req, ctx, 'LEVEL', news));
        return jsonResponse({ emailSent, guests } satisfies GuestLevelChanged);
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Args>('pm_projects.manage_members', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse((await endGuestAccess(ctx, params.projectId, params.userId)) satisfies GuestEnded);
    }),
);
