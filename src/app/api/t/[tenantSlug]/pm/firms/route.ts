/**
 * The firms people of a workspace come from (Islestone module 8.4h). GET (`pm_admin.view`)
 * with the people of each. POST (`pm_projects.manage_members`) adds one: a 409
 * `FIRM_NAME_TAKEN` or `FIRM_NAME_RETIRED` where the workspace has the name.
 */
import type { NextRequest } from 'next/server';

import { CreateFirmSchema } from '@/app-layer/schemas/pm/firm.schemas';
import { createFirm, getFirms } from '@/app-layer/usecases/pm/firms';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getFirms(ctx))));

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.manage_members', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await createFirm(ctx, await parseJsonBody(req, CreateFirmSchema)), { status: 201 });
    }),
);
