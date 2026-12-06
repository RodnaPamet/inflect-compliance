/**
 * /api/t/:slug/admin/external-auditors (#6044, auditor step 15)
 *
 * GET  — every External auditor's grant, the audit cycles a grant may name,
 *        and the tenant's default for a new one.
 * POST — invite an External auditor: the invitation and its grant in one
 *        transaction, then the acceptance link by email (the shared invite
 *        budget, 20/hr per tenant).
 *
 * Both require admin.members.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { InviteExternalAuditorSchema } from '@/app-layer/schemas/external-auditor.schemas';
import { inviteExternalAuditor, listExternalAuditors } from '@/app-layer/usecases/external-auditors';
import { chargeInviteBudget, emailInviteLink } from '../_lib/create-invite-handler';

export const GET = withApiErrorHandling(
    requirePermission('admin.members', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listExternalAuditors(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission('admin.members', async (req: NextRequest, _routeArgs, ctx) => {
        const limited = chargeInviteBudget(req, ctx);
        if (limited) return limited;

        const input = InviteExternalAuditorSchema.parse(await req.json());
        const result = await inviteExternalAuditor(ctx, input);
        const emailSent = await emailInviteLink(req, ctx, result.invite, result.url, result.invite.role);

        return jsonResponse(
            { grantId: result.grantId, inviteId: result.invite.id, url: result.url, emailSent },
            { status: 201 },
        );
    }),
);
