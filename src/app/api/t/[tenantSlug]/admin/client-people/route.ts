/**
 * /api/t/:slug/admin/client-people (Infleqt Audit 2c, #6233)
 *
 * GET  — the workspace's Clients and the Client invitations still waiting.
 * POST — invite a person at the audited company with their level, then the
 *        acceptance link by email, in the INVITER's language (owner decision
 *        50), on the shared invite budget (20/hr per tenant).
 *
 * Both require admin.members, and an audit-edition workspace.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { InviteClientSchema } from '@/app-layer/schemas/client-people.schemas';
import { inviteClientPerson, listClientPeople } from '@/app-layer/usecases/client-people';
import { chargeInviteBudget, emailInviteLink, inviterLocale } from '../_lib/create-invite-handler';

export const GET = withApiErrorHandling(
    requirePermission('admin.members', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listClientPeople(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission('admin.members', async (req: NextRequest, _routeArgs, ctx) => {
        const limited = chargeInviteBudget(req, ctx);
        if (limited) return limited;

        const input = InviteClientSchema.parse(await req.json());
        const result = await inviteClientPerson(ctx, input);
        const emailSent = await emailInviteLink(
            req,
            ctx,
            result.invite,
            result.url,
            result.invite.role,
            inviterLocale(req),
        );

        return jsonResponse({ inviteId: result.invite.id, url: result.url, emailSent }, { status: 201 });
    }),
);
