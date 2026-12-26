/**
 * The sample project (Islestone module 8.2). `POST { language }` makes it, a 201
 * with its id, key prefix and name; a 409 `SAMPLE_PROJECT_EXISTS` while the
 * workspace has one. It is deleted as any project is, `DELETE
 * /pm/projects/<id>`. The route's key is `pm_admin.manage`, because the sample
 * brings a team; the usecase also asks to create and to delete a project, and that
 * a person asks.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { SampleProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { createSampleProject } from '@/app-layer/usecases/pm/sample-project';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const { language } = await parseJsonBody(req, SampleProjectSchema);
        return jsonResponse(await createSampleProject(ctx, language), { status: 201 });
    }),
);
