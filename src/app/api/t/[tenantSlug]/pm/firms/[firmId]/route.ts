/** Rename a firm, retire it or bring it back (Islestone module 8.4h; `pm_projects.manage_members`). A firm is never deleted. */
import type { NextRequest } from 'next/server';

import { UpdateFirmSchema } from '@/app-layer/schemas/pm/firm.schemas';
import { updateFirm } from '@/app-layer/usecases/pm/firms';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; firmId: string }>('pm_projects.manage_members', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await updateFirm(ctx, params.firmId, await parseJsonBody(req, UpdateFirmSchema)));
    }),
);
