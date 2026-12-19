/**
 * The PM intake forms a member may send a request through now (GET,
 * `pm_projects.view`; Islestone module A8; Islestone's route of the same
 * path, same licensor): published, for members, in a visible, live project
 * whose intake is on.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listOpenIntakeForms } from '@/app-layer/usecases/pm/intake-form';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listOpenIntakeForms(ctx));
    }),
);
