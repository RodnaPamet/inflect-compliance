/**
 * An audit firm's staff on one client (Infleqt Audit 1b).
 *
 *   GET    — the client's assigned staff and the firm's staff who could be
 *   POST   — body `{ userId }`: assign a staff member as the client's Auditor
 *   DELETE — `?userId=`: take a staff member off the client, at once
 *
 * Every verb is a partner's or manager's: `canManageMembers` (the firm's
 * Owners and Admins), audited on refusal by `requireOrgPermission`. The
 * usecase asks it again, and refuses an organization that is not an audit
 * firm (`NOT_IN_EDITION`).
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import {
    assignStaffToClient,
    listClientTeam,
    unassignStaffFromClient,
} from '@/app-layer/usecases/firm-client-team';

type Params = { orgSlug: string; tenantId: string };

const AssignBody = z.object({ userId: z.string().min(1).max(64) }).strict();

export const GET = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (_req, { params }, ctx) => {
        return NextResponse.json(await listClientTeam(ctx, params.tenantId));
    }),
);

export const POST = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (req, { params }, ctx) => {
        const body = await parseJsonBody(req, AssignBody);
        const result = await assignStaffToClient(ctx, params.tenantId, body.userId);
        return NextResponse.json(result, { status: result.assigned ? 201 : 200 });
    }),
);

export const DELETE = withApiErrorHandling(
    requireOrgPermission<Params>('canManageMembers', async (req, { params }, ctx) => {
        const userId = req.nextUrl.searchParams.get('userId');
        if (!userId) throw badRequest('Name the staff member to take off the client.');
        await unassignStaffFromClient(ctx, params.tenantId, userId);
        return NextResponse.json({ removed: true });
    }),
);
