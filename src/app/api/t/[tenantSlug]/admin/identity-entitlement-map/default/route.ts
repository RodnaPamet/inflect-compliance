/**
 * PUT /api/t/{slug}/admin/identity-entitlement-map/default — set or clear the
 * joiner's fallback group.
 *
 * `{ group: { groupId, groupName } }` sets it, `{ group: null }` clears it.
 * Both the id and the name are required to set it (owner decision 5: a plan
 * that falls back names the group, and the name is stored because the
 * directory lookup is unavailable exactly when it is most needed). The usecase
 * refuses a blank name with its own sentence.
 *
 * OWNER-only, `admin.tenant_lifecycle`, for the reason its sibling gives: the
 * fallback decides which group a new employee lands in when their department
 * has no rule.
 */
import { z } from 'zod';

import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import {
    readDefaultJoinerGroup,
    setDefaultJoinerGroup,
    ENTITLEMENT_MAP_LIMITS,
} from '@/app-layer/usecases/identity-entitlement-map';

const Body = z
    .object({
        group: z
            .object({
                groupId: z.string().max(ENTITLEMENT_MAP_LIMITS.groupId),
                groupName: z.string().max(ENTITLEMENT_MAP_LIMITS.groupName),
            })
            .strict()
            .nullable(),
    })
    .strict();

export const PUT = withApiErrorHandling(
    requirePermission('admin.tenant_lifecycle', async (req, _routeArgs, ctx) => {
        const body = Body.parse(await req.json());
        await setDefaultJoinerGroup(ctx, body.group);
        return jsonResponse({ defaultGroup: await readDefaultJoinerGroup(ctx) });
    }),
);
