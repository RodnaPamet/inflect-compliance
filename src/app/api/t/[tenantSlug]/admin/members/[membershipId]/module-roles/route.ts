/**
 * `PUT /api/t/:slug/admin/members/:membershipId/module-roles` — set or remove a
 * member's role within a role-layered module (owner decisions 802 and 818;
 * today only PM, Islestone's module).
 *
 * Body `{ module, role, version }`: `role` the module role to hold, or `null`
 * to fall back to the default from the inflect role (decision 817); `version`
 * the row's version as read, or `null` when there was no row. Returns the role
 * before and after, the row's new version and whether anything changed.
 *
 * `admin.members` (decision 818). The usecase also requires a person, a
 * workspace that holds the module, an assignable role, an active member who is
 * not confined and not the workspace's owner, and `admin.owner_management` for
 * the module's OWNER role (`setMembershipModuleRole`). The members catch-all
 * rule in `ROUTE_PERMISSIONS` records the same key.
 */
import type { NextRequest } from 'next/server';

import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { setMembershipModuleRole } from '@/app-layer/usecases/module-roles';

type Params = { tenantSlug: string; membershipId: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('admin.members', async (req: NextRequest, { params }, ctx) => {
        const result = await setMembershipModuleRole(ctx, params.membershipId, await req.json());
        return jsonResponse(result);
    }),
);
