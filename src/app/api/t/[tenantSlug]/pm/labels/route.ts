/**
 * Labels: list (`?teamId=` adds that team's labels to the workspace's) and
 * create. (Islestone module A2; Islestone's route of the same path, same
 * licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createLabel, listLabels } from '@/app-layer/usecases/pm/label';
import { CreateLabelSchema, ListLabelsQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const query = ListLabelsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listLabels(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateLabelSchema);
        return jsonResponse(await createLabel(ctx, input), { status: 201 });
    }),
);
