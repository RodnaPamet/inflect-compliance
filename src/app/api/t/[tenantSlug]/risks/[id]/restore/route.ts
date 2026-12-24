import { NextRequest } from 'next/server';
import { restoreRisk } from '@/app-layer/usecases/risk';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; id: string };

/**
 * Undoes a soft delete, so it can resurrect a record an admin removed. `risks.edit` is the key `restoreRisk`
 * asserts, and `admin.manage` matches the `assertCanAdmin` it reaches through
 * `restoreEntity`, so the
 * middleware is the layer that denies — and a middleware denial is the only
 * one that writes an AUTHZ_DENIED audit row. See docs/epic-c-security.md (C.1).
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>(['admin.manage', 'risks.edit'], async (_req: NextRequest, { params }, ctx) => {
        const result = await restoreRisk(ctx, params.id);
        return jsonResponse(result);
    }),
);
