/**
 * GET    /api/t/{slug}/admin/identity-entitlement-map — the joiner's map.
 * PUT    /api/t/{slug}/admin/identity-entitlement-map — add or replace one rule.
 * DELETE /api/t/{slug}/admin/identity-entitlement-map — remove one rule.
 *
 * The department → security-group map the joiner pass plans with. Until this
 * route existed the writer (`identity-entitlement-map`, #2839) had no caller,
 * so a tenant could not clear `NO_DEPARTMENT_MAP` through the product.
 *
 * OWNER-only, `admin.tenant_lifecycle`: a rule decides which security group a
 * new employee's account is created in, which is authority of the same class
 * as the write policy the joiner runs under. A SIBLING of
 * admin/identity-joiner-passes rather than nested under it, so a later change
 * to that report's key cannot reach these writes; its own rule in
 * `route-permissions.ts` names this path exactly.
 *
 * The department travels in the BODY, on DELETE too: it is HRIS text matched
 * exactly, spaces, slashes and all, and a path segment would have to be
 * encoded and decoded to survive.
 */
import { z } from 'zod';

import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import {
    listDepartmentGroupRules,
    readDefaultJoinerGroup,
    removeDepartmentGroupRule,
    setDepartmentGroupRule,
    ENTITLEMENT_MAP_LIMITS,
} from '@/app-layer/usecases/identity-entitlement-map';

const RuleBody = z
    .object({
        department: z.string().max(ENTITLEMENT_MAP_LIMITS.department),
        groupId: z.string().max(ENTITLEMENT_MAP_LIMITS.groupId),
        groupName: z.string().max(ENTITLEMENT_MAP_LIMITS.groupName).nullish(),
    })
    .strict();

const RemoveBody = z
    .object({ department: z.string().max(ENTITLEMENT_MAP_LIMITS.department) })
    .strict();

export const GET = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (_req, _routeArgs, ctx) => {
        const [rules, defaultGroup] = await Promise.all([
            listDepartmentGroupRules(ctx),
            readDefaultJoinerGroup(ctx),
        ]);
        return jsonResponse({ rules, defaultGroup });
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (req, _routeArgs, ctx) => {
        const body = RuleBody.parse(await req.json());
        const rule = await setDepartmentGroupRule(ctx, {
            department: body.department,
            groupId: body.groupId,
            groupName: body.groupName?.trim() ? body.groupName : null,
        });
        return jsonResponse({ rule });
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (req, _routeArgs, ctx) => {
        const body = RemoveBody.parse(await req.json());
        await removeDepartmentGroupRule(ctx, body.department);
        return jsonResponse({ removed: true });
    }),
);
