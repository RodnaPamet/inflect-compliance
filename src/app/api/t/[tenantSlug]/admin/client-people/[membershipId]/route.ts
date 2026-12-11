/**
 * /api/t/:slug/admin/client-people/:membershipId (Infleqt Audit 2c, #6233)
 *
 * PATCH — change a Client's level in place, audited (owner decision 49).
 *
 * Requires admin.members, and an audit-edition workspace.
 */
import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { SetClientLevelSchema } from '@/app-layer/schemas/client-people.schemas';
import { setClientLevel } from '@/app-layer/usecases/client-people';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; membershipId: string }>(
        'admin.members',
        async (req: NextRequest, { params }, ctx) => {
            const input = SetClientLevelSchema.parse(await req.json());
            return jsonResponse(await setClientLevel(ctx, { membershipId: params.membershipId, level: input.level }));
        },
    ),
);
