/**
 * Archive or restore one of a project's recipient lists (`{ archived }`): an
 * archived list names nobody until it is restored. (Islestone module A12g;
 * Islestone's `archive` and `restore` routes, same licensor; its owner
 * decision 141.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setRecipientListArchived } from '@/app-layer/usecases/pm/recipient-list';
import { ArchiveRecipientListSchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; listId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await setRecipientListArchived(ctx, params.projectId, params.listId, (await parseJsonBody(req, ArchiveRecipientListSchema)).archived));
    }),
);
