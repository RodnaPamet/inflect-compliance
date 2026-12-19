/**
 * Set or clear (`{ "value": null }`) one custom field's value on a work item
 * (PUT; `If-Match` optional, the version increases). (Islestone module A5a;
 * Islestone's route of the same path, same licensor.) The route asks
 * `pm_work_items.edit`; the usecase asks the module gate and the key again,
 * and every read and write carries project visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemCustomFieldValue } from '@/app-layer/usecases/pm/custom-field';
import { SetCustomFieldValueSchema } from '@/app-layer/schemas/pm/custom-field.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; fieldId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetCustomFieldValueSchema);
        return jsonResponse(await setWorkItemCustomFieldValue(ctx, params.workItemId, params.fieldId, input.value, expectedVersionFrom(req)));
    }),
);
