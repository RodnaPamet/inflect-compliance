import { NextRequest } from 'next/server';
import { purgePolicy } from '@/app-layer/usecases/policy';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; id: string };

/**
 * IRREVERSIBLE hard delete of a soft-deleted policy.
 *
 * TWO keys, as the `bulk/delete` sibling asks: `purgePolicy` asserts
 * `assertCanAdminPolicies`, the coarse ADMIN tier AND `policies.edit`, so the
 * route names both and a refusal is recorded here. See #2117.
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>(['admin.manage', 'policies.edit'], async (_req: NextRequest, { params }, ctx) => {
        const result = await purgePolicy(ctx, params.id);
        return jsonResponse(result);
    }),
);
