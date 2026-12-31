/**
 * How much AI the module used in this workspace, by month, kind and project (Islestone
 * module 8.1c): GET (`pm_admin.view`). Numbers alone: a project the reader does not see
 * has no name here, and nothing that was asked or answered is read.
 */
import type { NextRequest } from 'next/server';

import { getAiUse } from '@/app-layer/usecases/pm/ai-use';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getAiUse(ctx))));
