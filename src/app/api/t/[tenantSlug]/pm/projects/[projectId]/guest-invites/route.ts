/**
 * Let a person of another company into the project (Islestone module 8.4g). It charges the
 * workspace's hourly budget of invitations, which every route that emails one shares.
 *
 * The link of an invitation is answered only when no email went out, so that it can be
 * sent by hand; otherwise nobody but the person invited has it.
 */
import type { NextRequest } from 'next/server';

import { InviteProjectGuestSchema } from '@/app-layer/schemas/pm/project-guests.schemas';
import { inviteProjectGuest } from '@/app-layer/usecases/pm/project-guests';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import type { GuestInvited } from '@/lib/pm/guests/types';
import { chargeInviteBudget } from '@/lib/security/invite-budget';
import { mailGuestNews } from '@/lib/pm/server/guest-news.server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.manage_members', async (req: NextRequest, { params }, ctx) => {
        const limited = chargeInviteBudget(req, ctx);
        if (limited) return limited;
        const done = await inviteProjectGuest(ctx, params.projectId, await parseJsonBody(req, InviteProjectGuestSchema));
        const emailSent = await mailGuestNews(req, ctx, done.did, done.news, done.did === 'INVITED' ? done : undefined);
        const answer: GuestInvited =
            done.did === 'INVITED'
                ? { did: 'INVITED', emailSent, link: emailSent ? null : publicBaseUrl(req) + done.url, guests: done.guests }
                : { did: 'ADDED', emailSent, guests: done.guests };
        return jsonResponse(answer, { status: 201 });
    }),
);
