/**
 * The people on one of the workspace's recipient lists: PUT sets the whole set, PATCH
 * adds and removes people, so two people editing one list never undo each
 * other. (Islestone module A12g; Islestone's route of the
 * same path, same licensor; its owner decision 140.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { changeRecipientListMembers, setRecipientListMembers } from '@/app-layer/usecases/pm/recipient-list';
import { ChangeRecipientListMembersSchema, SetRecipientListMembersSchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; listId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await setRecipientListMembers(ctx, null, params.listId, (await parseJsonBody(req, SetRecipientListMembersSchema)).userIds));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; listId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await changeRecipientListMembers(ctx, null, params.listId, await parseJsonBody(req, ChangeRecipientListMembersSchema)));
    }),
);
