/**
 * One's own time entry: change its date, minutes, item, billable flag or
 * description (PATCH; `If-Match` optional, 409 `VERSION_CONFLICT` with the
 * current entry) and remove it for good (DELETE). Another person's entry is a
 * 404. (Islestone module A19c; Islestone's route of the same path, same
 * licensor; its owner decisions 264, 267 and 277.) The route asks
 * `pm_time.track`; the usecase asks the module gate, the key and a signed-in
 * person again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteTimeEntry, updateTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import { UpdateTimeEntrySchema } from '@/app-layer/schemas/pm/time-entry.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timeEntryId: string }>('pm_time.track', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateTimeEntrySchema);
        return jsonResponse(await updateTimeEntry(ctx, params.timeEntryId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timeEntryId: string }>('pm_time.track', async (_req: NextRequest, { params }, ctx) => {
        await deleteTimeEntry(ctx, params.timeEntryId);
        return jsonResponse({ deleted: true });
    }),
);
