/**
 * GET /api/org/[orgSlug]/members/leaver-access?userId=…&act=remove|demote
 * GET /api/org/[orgSlug]/members/leaver-access?userId=…&act=unassign&tenantId=…
 *
 * What stops, and what goes on, in the organization's workspaces when this
 * member is removed, loses the organization's administration, or is taken off
 * one client: asked by the dialogs before each.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { previewOrgMemberLeaving } from '@/app-layer/usecases/leaver-access-views';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireOrgPermission } from '@/lib/security/org-permission-middleware';

const Asked = z.discriminatedUnion('act', [
    z.object({ act: z.enum(['remove', 'demote']), userId: z.string().min(1) }).strict(),
    z.object({ act: z.literal('unassign'), userId: z.string().min(1), tenantId: z.string().min(1) }).strict(),
]);

export const GET = withApiErrorHandling(
    requireOrgPermission<{ orgSlug: string }>('canManageMembers', async (req, _args, ctx) =>
        NextResponse.json(await previewOrgMemberLeaving(ctx, Asked.parse(Object.fromEntries(new URL(req.url).searchParams)))),
    ),
);
