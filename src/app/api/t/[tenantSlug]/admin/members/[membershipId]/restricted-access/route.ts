/**
 * `PUT /api/t/:slug/admin/members/:membershipId/restricted-access` — grant or
 * take away a member's access to payroll, bank or treasury data (Inflect
 * Business P02.1c; U20, owner decision 2026-12-13).
 *
 * Body `{ keys: string[] }`: the whole set of restricted keys the membership
 * should hold afterwards (`erp.payroll_view`, `erp.bank_view`,
 * `erp.treasury_view`); `[]` takes every one away. Returns the set before and
 * after, what was added and removed, and whether anything changed.
 *
 * `admin.owner_management`, which among the built-in roles only OWNER holds,
 * and no API key carries. The usecase also requires the caller's built-in
 * role to be OWNER and a person, and adds a key only for an active member of a
 * workspace that holds ERP (`setMembershipRestrictedAccess`). The rule sits
 * ABOVE the `admin/members(/.*)?` catch-all in `ROUTE_PERMISSIONS`, which
 * matches first-wins and would otherwise record `admin.members`.
 */
import type { NextRequest } from 'next/server';

import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { setMembershipRestrictedAccess } from '@/app-layer/usecases/membership-restricted-access';

type Params = { tenantSlug: string; membershipId: string };

export const PUT = withApiErrorHandling(
    requirePermission<Params>('admin.owner_management', async (req: NextRequest, { params }, ctx) => {
        const result = await setMembershipRestrictedAccess(ctx, params.membershipId, await req.json());
        return jsonResponse(result);
    }),
);
